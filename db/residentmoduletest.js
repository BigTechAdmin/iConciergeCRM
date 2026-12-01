/* =============================================================================
 * LGERP — resident-app module parity (static consistency check)
 *
 * The resident app exposes its modules from THREE independently hand-authored
 * places: the Home-screen tiles (apps/mobile/src/screens/HomeScreen.tsx), the
 * left-hand drawer menu (apps/mobile/src/components/AppHeader.tsx), and the
 * staff-facing toggle list (apps/web/src/ResidentAppSettings.tsx). Nothing
 * forces these three lists to agree — they drifted apart once already (a
 * module visible on the Home screen but missing from the drawer, and two
 * drawer entries wired to a generic "Placeholder" screen even after their
 * real screens were built). This suite parses all three files with regexes
 * and asserts:
 *   1. The set of module keys is IDENTICAL across all three files.
 *   2. Every AppHeader MENU item that carries one of those module keys is
 *      wired to a real screen (`to:`), never a `placeholder:` stub — a
 *      module key means "this is a real, working feature", so pairing one
 *      with a placeholder is always a bug, not a legitimate coming-soon item.
 *
 * It also checks that the two LODGEMENT WIZARDS stay the same as each other.
 * The resident service-request form and the councillor-request form are separate
 * files by necessity (different endpoints, different catalogues), but they are
 * the same journey and a councillor is usually also a resident. Two lodgement
 * forms that behave differently is a thing to learn twice for no reason, so the
 * shared shape — the step indicator, the Cancel/Continue then Back/Submit
 * footers, save-as-draft, and rendering a `date` as a date picker and a
 * `checkbox` as a checkbox — is asserted rather than left to drift.
 *
 * No database is needed — this is pure source-file analysis, so it runs fast
 * and catches the drift at test time rather than in a support ticket.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOME_SCREEN = path.join(ROOT, 'apps/mobile/src/screens/HomeScreen.tsx');
const APP_HEADER = path.join(ROOT, 'apps/mobile/src/components/AppHeader.tsx');
/* THE SWITCH CATALOGUE MOVED, AND THAT IS WHY THIS SUITE GOT SHORTER.
   It used to read a hand-written list of thirteen keys out of the staff app's
   ResidentAppSettings.tsx, because there were three copies of that list and
   nothing kept them in step. There are two now: this catalogue, which the API
   serves to the screen, and the resident app's own Home tiles and drawer. So
   this suite still asks the same question — is every tile switchable, and is
   every switch a tile — it just asks it of the place the answer now lives. */
const RESIDENT_SETTINGS = path.join(ROOT, 'apps/api/src/config/modules.catalogue.ts');
const SR_WIZARD = path.join(ROOT, 'apps/mobile/src/screens/NewServiceRequestScreen.tsx');
const CR_WIZARD = path.join(ROOT, 'apps/mobile/src/screens/NewCouncillorRequestScreen.tsx');

let failures = 0;
function fail(msg) { console.error(`  ❌  ${msg}`); failures++; }
function pass(msg) { console.log(`  ✅  ${msg}`); }

function read(file) {
  if (!fs.existsSync(file)) { fail(`Missing expected source file: ${file}`); return ''; }
  return fs.readFileSync(file, 'utf8');
}

/* ===========================================================================
 * THE COMMENT STRIPPER, WHICH IS NOW SOMEBODY ELSE'S JOB.
 *
 * Nearly every check below measures source with the comments taken out, and it
 * has to: this file and the screens it reads both explain these rules at length,
 * and a scan that reads comments finds the defect written out in the prose above
 * the fix. So the stripper is load-bearing for every number this suite reports.
 *
 * It used to be written out HERE, TWENTY-TWO times over, as the same pair of
 * regular expressions copied from section to section, eleven of those with a third
 * for JSX comments. Not one copy knew that a string literal exists, and between
 * them they had two holes:
 *
 *   1. A COMMENT OPENER INSIDE A STRING opened a comment. In this app that is
 *      `input.accept = 'application/pdf,image/*'` in src/util/image.ts, which hid
 *      the whole of the resident web-fallback document picker, plus the tail of
 *      four lines where a pattern ends in an escaped slash (src/apiBase.ts,
 *      ContactScreen.tsx).
 *   2. THE JSX-COMMENT PATTERN OVER-MATCHED, and this one turned out to be worse.
 *      It looked for a brace, a block comment and a closing brace; being
 *      non-greedy it ran from the brace to the first comment ANYWHERE LATER whose
 *      closer happened to be followed by a brace. So a function that opens with a
 *      block comment, or a TypeScript object type whose members are documented
 *      one by one, swallowed everything in between: 35 lines of startup/
 *      Bootstrap.tsx, 31 of pwa/sw.js, 19 of util/nativePush.ts, 18 of
 *      NewWasteBookingScreen's edit payload, 13 of startup/bootstrap.ts and 10 of
 *      councils/resolve.cjs.
 *
 * 141 lines of the resident app were invisible to this entire suite, and every
 * number it printed was quietly wrong by an amount nobody could state.
 *
 * ONE CAPABILITY, ONE PLACE — the rule this suite enforces about the product's
 * own components, now applied to the gate's own tooling. The stripper is a lexer
 * that knows about strings, template literals and their holes, and regular
 * expressions; it lives in db/stripcomments.js, it is shared with
 * db/staffnavtest.js, and everything about what it handles, what it deliberately
 * does not, and why it throws rather than guessing is documented there.
 *
 * TWO VARIANTS, and which one to use is not a matter of taste:
 *   code()             — each comment becomes one space. Shortest output.
 *   codeKeepingLines() — same lexer, but output is the same LENGTH as the input,
 *                        so line numbers in a failure message still point at the
 *                        right line and an offset measured on the raw text still
 *                        slices the right region.
 * Because the lexer THROWS on source it cannot read, it wants a whole file: strip
 * first and slice the result, never slice a fragment and strip that, or a
 * fragment that happens to begin inside a template literal stops the suite.
 * ======================================================================== */
const { code, codeKeepingLines, htmlCode, CASES, selfTestProblems, throwsLoudly } = require('./stripcomments.js');

console.log('\n  The comment stripper every number below is measured through');
{
  /* Asserted, not trusted, and in both directions that can go wrong.

     First the synthetic cases, which live beside the lexer so that this suite and
     db/staffnavtest.js run the SAME set — being able to fix one copy and leave
     the other broken is the failure this whole pass was cleaning up. They cover
     this app's shapes specifically: a comment opener assigned to a property
     rather than written as a JSX attribute, a pattern ending in an escaped slash,
     an apostrophe in React Native <Text> prose, and a division inside a template
     hole. */
  const problems = selfTestProblems();
  if (problems.length) {
    fail(`The shared comment stripper (db/stripcomments.js) is fooled by a comment marker that is not a comment: ${problems.join('; ')}. Every check in this file measures source through it, so until this passes none of the numbers below mean anything.`);
  } else {
    pass(`The comment stripper is not fooled by a comment marker inside a string, a template literal or a regular expression (${CASES.length} cases, staff-app and resident-app shapes, through both variants).`);
  }

  /* And it has to FAIL LOUDLY rather than guess, because the damage the old one
     did was silent for months. */
  if (!throwsLoudly('const a = 1; /* opened and never closed\nconst b = 2;')
    || !throwsLoudly('<Text>a "quoted /* aside" in prose</Text>')
    || throwsLoudly("input.accept = 'application/pdf,image/*';")) {
    fail('The comment stripper no longer stops the suite when it meets source it cannot read. It must throw on an unterminated block comment and on a comment marker inside quotes that sit where prose sits rather than where a value goes, and it must NOT throw on the resident document picker\'s accept string. Guessing is how the old one did its damage.');
  } else {
    pass('…and it stops the suite rather than guessing when it cannot tell a string from prose.');
  }

  /* THE REAL SITES, each named by something that exists only INSIDE a region the
     old strippers swallowed, so this cannot pass by measuring nothing: delete the
     region and the check fails. One per distinct cause, and the resident app's
     two causes are different from the staff app's one. */
  const wasHidden = [
    ['src/util/image.ts', 'input.onchange', 'the resident web-fallback document picker, hidden by the wildcard in its own accept string'],
    ['src/startup/Bootstrap.tsx', 'Connecting to your council', 'the startup connecting screen, hidden by a function that opens with a block comment'],
    ['src/util/nativePush.ts', 'getDeviceToken', 'the native push module contract, hidden by a documented object type'],
    ['src/screens/NewWasteBookingScreen.tsx', 'clearIntake: Object.keys(answers).length === 0', 'the waste-booking edit payload that clears emptied intake'],
    ['pwa/sw.js', 'showNotification', 'the service worker\'s push handler'],
  ];
  const stillBlind = [];
  for (const [f, needle, what] of wasHidden) {
    const src = read(path.join(ROOT, 'apps/mobile', f));
    if (!src.includes(needle)) { stillBlind.push(`${f}: "${needle}" is not in the file at all any more, so this check has stopped proving anything — find what it was renamed to`); continue; }
    if (!code(src).includes(needle)) stillBlind.push(`${f}: ${what} is invisible to every check in this file`);
  }
  if (stillBlind.length) {
    fail(`Source that this suite is supposed to be reading is still being stripped away before it gets there: ${stillBlind.join('; ')}.`);
  } else {
    pass('The five regions the old strippers swallowed are all read now: the document picker, the startup screen, the push contract, the waste edit payload and the service worker.');
  }
}

// --- 1. Extract module keys from HomeScreen.tsx's Row objects: `key: 'xxx'`,
//        plus whether each tile navigates to a real screen (`go: nav(...)`)
//        or is itself an honest coming-soon stub (`go: soon(...)`). ---
const homeSrc = read(HOME_SCREEN);
const homeRows = [...homeSrc.matchAll(/\{\s*key:\s*'([a-z0-9_]+)'[^}]*\}/g)];
const homeKeys = new Set(homeRows.map((m) => m[1]));
const homeRealKeys = new Set(homeRows.filter((m) => /go:\s*nav\(/.test(m[0])).map((m) => m[1]));

// --- 2. Extract AppHeader.tsx MENU entries: whole objects, so we can also
//        check to:/placeholder: wiring per module key. ---
const headerSrc = read(APP_HEADER);
const menuBlockMatch = headerSrc.match(/const MENU:[^=]*=\s*\[([\s\S]*?)\n\];/);
if (!menuBlockMatch) fail('Could not locate the MENU array in AppHeader.tsx — has its shape changed?');
const menuBlock = menuBlockMatch ? menuBlockMatch[1] : '';
const menuItems = [...menuBlock.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
const menuKeys = new Set();
const menuPlaceholdersWithModule = [];
for (const item of menuItems) {
  const moduleMatch = item.match(/module:\s*'([a-z0-9_]+)'/);
  if (!moduleMatch) continue;
  const key = moduleMatch[1];
  menuKeys.add(key);
  if (/placeholder:/.test(item) && !/\bto:/.test(item)) menuPlaceholdersWithModule.push(key);
}

// --- 3. Extract ResidentAppSettings.tsx's MODULES keys: `key: 'xxx'` ---
const settingsSrc = read(RESIDENT_SETTINGS);
// Only the resident side of the catalogue: the staff keys in the same file are
// a different key space (permission modules) and have no resident tile.
const settingsKeys = new Set([...settingsSrc.matchAll(/key:\s*'([a-z0-9_]+)',\s*side:\s*'resident'/g)].map((m) => m[1]));

console.log('Resident-app module keys found:');
console.log(`  HomeScreen.tsx           (${homeKeys.size}): ${[...homeKeys].sort().join(', ')}`);
console.log(`  AppHeader.tsx MENU       (${menuKeys.size}): ${[...menuKeys].sort().join(', ')}`);
console.log(`  modules.catalogue.ts     (${settingsKeys.size}): ${[...settingsKeys].sort().join(', ')}`);

function diff(a, b) { return [...a].filter((x) => !b.has(x)); }

if (homeKeys.size === 0) fail('HomeScreen.tsx yielded zero module keys — regex likely broken.');
if (menuKeys.size === 0) fail('AppHeader.tsx yielded zero module keys — regex likely broken.');
if (settingsKeys.size === 0) fail('modules.catalogue.ts yielded zero resident module keys — regex likely broken.');

const homeNotMenu = diff(homeKeys, menuKeys);
const menuNotHome = diff(menuKeys, homeKeys);
const homeNotSettings = diff(homeKeys, settingsKeys);
const settingsNotHome = diff(settingsKeys, homeKeys);

if (homeNotMenu.length) fail(`Home-screen tile(s) with no matching drawer-menu entry: ${homeNotMenu.join(', ')}`);
if (menuNotHome.length) fail(`Drawer-menu entry(ies) with no matching Home-screen tile: ${menuNotHome.join(', ')}`);
if (homeNotSettings.length) fail(`Home-screen tile(s) with no switch in the module catalogue: ${homeNotSettings.join(', ')}`);
if (settingsNotHome.length) fail(`Resident module switch(es) with no matching Home-screen tile: ${settingsNotHome.join(', ')}`);

// A drawer item pointing at "placeholder:" is only a bug when the SAME module
// is a real, working tile on the Home screen (go: nav(...)) — i.e. a real
// screen demonstrably exists and the drawer just isn't wired to it. A module
// that is consistently a coming-soon stub on both Home and the drawer is fine.
// (Councillor Requests used to be the example here; it is now fully built. The
// Language entry that was named here as the remaining honest stub has since
// been removed altogether, so at the time of writing there is no stub left to
// name. The rule still stands for the next one.)
const menuPlaceholderBugs = menuPlaceholdersWithModule.filter((key) => homeRealKeys.has(key));
if (menuPlaceholderBugs.length) {
  fail(`Drawer-menu item(s) are wired to "placeholder:" even though the same module has a real, working Home-screen tile — wire the drawer entry to the real screen: ${menuPlaceholderBugs.join(', ')}`);
}

/* ---- WHERE a module appears, which is not WHETHER it is on -----------------
 * A council can now put a resident module on the home screen, in the menu, or
 * both. Two things have to hold or the feature is a trap.
 *
 *   BOTH PLACES HAVE TO READ THE SAME SETTING. If the home screen filtered on
 *   placement and the drawer did not, unticking "home" would move a module
 *   rather than hide it, and the council would conclude the setting does
 *   nothing.
 *
 *   IT HAS TO STAY PRESENTATION. The app reads `placement` from app-config
 *   SEPARATELY from `modules`, and only `modules` decides what is reachable. If
 *   anybody ever folds the two together, a layout decision starts closing doors
 *   and a module "not on the home screen" stops answering from the menu too.
 */
{
  const authSrc = code(read(path.join(ROOT, 'apps/mobile/src/auth/AuthContext.tsx')));
  const homeGate = /isModuleOn\(r\.key\)\s*&&\s*isModuleIn\(r\.key,\s*'home'\)/.test(code(homeSrc));
  const menuGate = /isModuleOn\(m\.module\)\s*&&\s*isModuleIn\(m\.module,\s*'menu'\)/.test(code(headerSrc));
  const readsPlacement = /setPlacement\(cfg\.placement\s*\|\|\s*\{\}\)/.test(authSrc)
    && /setModules\(cfg\.modules\s*\|\|\s*\{\}\)/.test(authSrc);
  const defaultsBoth = /if \(!p \|\| typeof p !== 'object'\) return true;/.test(authSrc);
  if (!homeGate || !menuGate) {
    fail(`Only one of the two places a module appears is reading the council's placement setting (home=${homeGate}, menu=${menuGate}). Unticking one would MOVE a module rather than hide it, and a council would conclude the setting does nothing. Both HomeScreen.tsx and AppHeader.tsx must ask isModuleIn.`);
  } else if (!readsPlacement) {
    fail('AuthContext no longer reads `placement` from app-config beside `modules`. They are two maps on purpose: `modules` is access and is enforced on the server, `placement` is layout. A single map would make "not on the home screen" close the endpoint too.');
  } else if (!defaultsBoth) {
    fail('A module with no stored placement no longer defaults to BOTH places. The wrong way round is an empty home screen on the morning after a council upgrades, because an upgraded council has an empty placement map.');
  } else {
    pass('Both the home screen and the drawer read the council’s placement setting, it is carried separately from the module switches, and a module nobody has placed appears in both.');
  }
}

/* ---- AND THE SWITCH IS NAMED AFTER THE THING IT MOVES ----------------------
 * The catalogue describes a SERVICE ("Report a Problem", "Have Your Say") and
 * the app titles a TILE ("Service Requests", "Community Consultations"), and a
 * council may brand a tile besides ("iWasteless Noticeboard"). The two drifted
 * apart honestly and it does not matter until somebody has to act on it: an
 * administrator asked to take "Concierge" off the home screen will not find a
 * row called that, and one switching off "Have Your Say" cannot tell which of
 * fourteen tiles is about to disappear.
 *
 * So each row carries `shownAs` whenever the two names differ, and the screen
 * prints it. This asserts, against the home screen itself, that `shownAs` is
 * there when it is needed and absent when it is not — which is what catches a
 * tile renamed next year, rather than an administrator switching off the wrong
 * module and finding out from a resident.
 */
{
  const homeLabel = new Map(
    [...code(homeSrc).matchAll(/\{\s*key:\s*'([a-z0-9_]+)',\s*label:\s*'([^']*)'/g)].map((m) => [m[1], m[2]]),
  );
  /* The catalogue rows, read with their optional shownAs. Resident side only:
     the staff app has one menu and the label on it is the label here. */
  const rows = [...code(settingsSrc).matchAll(
    /key:\s*'([a-z0-9_]+)',\s*side:\s*'resident',\s*label:\s*'([^']*)'(?:,\s*shownAs:\s*'([^']*)')?/g,
  )];
  const wrong = [];
  for (const [, key, label, shownAs] of rows) {
    const tile = homeLabel.get(key);
    // A key with no home tile is already failed by the parity check above.
    if (!tile) continue;
    const says = shownAs || label;
    if (says !== tile) {
      wrong.push(shownAs
        ? `${key}: the screen says residents see “${shownAs}”, but the tile is called “${tile}”`
        : `${key}: the switch is called “${label}” and the tile is called “${tile}”, and nothing on the screen connects them — add shownAs: '${tile}'`);
    }
    if (shownAs && shownAs === label) {
      wrong.push(`${key}: shownAs repeats the label (“${label}”), which prints the same name twice. Leave it out when the two agree.`);
    }
  }
  if (!rows.length || !homeLabel.size) {
    fail(`The catalogue/home-label scan read ${rows.length} resident switch(es) and ${homeLabel.size} home tile(s). One of the two patterns has stopped matching, and a comparison of two empty sets passes for the wrong reason.`);
  } else if (wrong.length) {
    fail(`These module switches are not named after what a resident actually sees:\n      ${wrong.join('\n      ')}\n      An administrator acts on this screen and the resident lives with the result; the two have to be the same conversation.`);
  } else {
    pass(`All ${rows.length} resident module switches name the tile they govern — ${rows.filter((r) => r[3]).length} of them by saying what residents see it called, because the switch and the tile are not the same words.`);
  }
}

if (!failures) {
  pass(`All ${homeKeys.size} resident-app module keys agree across HomeScreen, the AppHeader drawer menu, and the module catalogue the switch screen is drawn from.`);
  pass('No module-gated drawer entry is left pointing at a placeholder screen.');
}

// ---------------------------------------------------------------------------
// Lodgement wizard parity
// ---------------------------------------------------------------------------
console.log('\n  Lodgement wizards');
const wizards = [
  ['service request', SR_WIZARD],
  ['councillor request', CR_WIZARD],
];
// Each entry: what to look for, and why it has to be there.
const WIZARD_RULES = [
  [/function StepDots\s*\(/, 'a step indicator'],
  [/title="Cancel"/, 'a Cancel action on the first step'],
  [/title="Continue"/, 'a Continue action on the first step'],
  [/title="Back"/, 'a Back action on the second step'],
  // Matched on the PREFIX, because the service-request wizard's button is now
  // "Submit this request". A resident lodged a request she had never seen the
  // type of by pressing a button labelled with the bare word on a two-step form
  // she believed she was still walking through; a control that creates a record
  // has to say that it creates the record. This rule asks for a submit action,
  // not for one particular sentence.
  [/title="Submit[^"]*"/, 'a Submit action on the second step'],
  [/Save as draft/, 'save-as-draft, so an interrupted lodgement is not lost'],
  // The renderer rules: a council configuring an intake field must get the same
  // behaviour wherever it is answered. Both of these used to degrade to a plain
  // text box, so a date question accepted whatever the person typed.
  [/fieldType === 'date'[\s\S]{0,120}DateField/, 'a real date picker for a `date` field'],
  [/fieldType === 'checkbox'[\s\S]{0,160}CheckRow/, 'a real checkbox for a `checkbox` field'],
  [/fieldType === 'select'[\s\S]{0,200}Select/, 'a dropdown for a `select` field'],
];
let wizardIssues = 0;
for (const [label, file] of wizards) {
  /* Through the shared stripper: every rule above is a thing the wizards' own
     comments talk about, and several of the patterns (`title="Submit…"`,
     `Save as draft`) are short enough to appear in a sentence explaining them. A
     rule that a comment can satisfy is not a rule. */
  const src = code(fs.readFileSync(file, 'utf8'));
  for (const [re, what] of WIZARD_RULES) {
    if (!re.test(src)) { fail(`The ${label} wizard is missing ${what} (${path.basename(file)}).`); wizardIssues++; }
  }
}
if (!wizardIssues) pass('Both lodgement wizards share the same steps, actions and intake-field rendering.');

// ---------------------------------------------------------------------------
// Editing a draft never drops a saved field
// ---------------------------------------------------------------------------
// The rule is absolute, for residents and for staff: re-saving a draft must not
// lose an answer that was already in it. portaltest.js proves the SERVER keeps
// what it is not re-sent. This proves the resident wizard never asks it to.
//
// The defect this guards was a race, not a missing field. `draftPending`
// disabled the save until the draft's own fields had arrived, and stopped there.
// But `performCreate` sends `propertyId` and `location` only when
// `selectedLoc.input` says which of the two this request type uses, and
// `selectedLoc` comes from the type's LOCATION RULE, a SECOND request, which
// lands after the draft does. In the gap between them the buttons were live and
// `input` was undefined, so both fields went to the server as undefined, the
// UPDATE does not COALESCE either column, and the resident's saved property and
// location were overwritten with NULL. They then had to find and retype the
// address they had already given.
//
// Asserted on the SHAPE of the wait, because the tempting wrong fix here is a
// delay: a sleep long enough to pass on a developer's laptop is a race again on
// a council's 4G. The save waits for the rule to be in hand, and for the rule to
// be THIS type's rule.
console.log('\n  Draft preservation (resident service request)');
{
  /* Read through the shared stripper. The three names below are DISCUSSED at
     length in the screen's own comments — eleven mentions of `draftPending`, four
     of which are the code — and `expr` takes the FIRST match, so on raw source the
     assertion is one reworded paragraph away from reading a sentence about the
     guard instead of the guard. It reads the same thing either way today; that is
     luck, not a property, and this is the file that explains the race in prose
     that quotes the fix. */
  const wiz = code(read(SR_WIZARD));
  const expr = (name) => (new RegExp(`const ${name} = ([^;]+);`).exec(wiz) || [, ''])[1].replace(/\s+/g, ' ').trim();
  const draftPending = expr('draftPending');
  const locRuleReady = expr('locRuleReady');
  const activeLocRule = expr('activeLocRule');

  if (!draftPending) {
    fail('NewServiceRequestScreen no longer has a `draftPending` guard at all. Saving a draft that has not loaded writes blanks over it.');
  } else if (!/locRuleReady/.test(draftPending)) {
    fail(`\`draftPending\` is \`${draftPending}\`. It waits for the draft's own fields and nothing else. The location is not one of those fields: performCreate decides whether to send propertyId or location from selectedLoc.input, which comes from the request type's location rule, and that is a second request that lands later. Save in the gap and the resident's saved property and location are overwritten with NULL, which is the one thing editing a draft may never do.`);
  } else if (!/prefilled/.test(draftPending)) {
    fail(`\`draftPending\` is \`${draftPending}\`. It no longer waits for the draft's own fields, so a save before the draft arrives blanks the description it already had.`);
  } else if (!/locRuleTypeId === typeId/.test(locRuleReady)) {
    fail(`\`locRuleReady\` is \`${locRuleReady}\`. "A rule has arrived" is not the same as "this type's rule has arrived": the rule is fetched per type, so a rule left over from a previously chosen type passes a bare null check and then describes the wrong type. It has to compare the type the rule was stamped with against the type on screen.`);
  } else if (!/locRuleTypeId === typeId/.test(activeLocRule)) {
    fail(`\`activeLocRule\` is \`${activeLocRule}\`. The form and the save read the rule through this, so it has to be the same identity check, otherwise the screen draws one type's location options while the save is gated on another's.`);
  } else {
    pass('A resident saving a draft waits for the request type\'s location rule, so a re-save can never blank the property or the address already in it.');
  }

  // The wrong fix, named. Nothing in this screen is allowed to wait on a clock.
  if (/setTimeout|setInterval/.test(wiz)) {
    fail('NewServiceRequestScreen now waits on a timer. A delay is not a fix for a race: it passes on a developer\'s laptop and loses the resident\'s address on a council\'s 4G. Wait on the state the save depends on.');
  } else {
    pass('Nothing in the resident request wizard waits on a clock.');
  }

  // And the reason the wait is needed, so a future reader is not left guessing
  // why draftPending cares about a location rule at all.
  if (!/propertyId: input === 'property'/.test(wiz) || !/location: input && input !== 'property'/.test(wiz)) {
    fail('performCreate no longer decides propertyId/location from `input`. If that has genuinely changed, re-check what `draftPending` has to wait for before relaxing it: the guard above exists because those two fields are sent as undefined when the location rule is not in hand.');
  } else {
    pass('performCreate still derives propertyId and location from the type\'s location rule, which is what draftPending waits for.');
  }
}

// ---------------------------------------------------------------------------
// Header consistency
// ---------------------------------------------------------------------------
// Reported as: "some screens open with a back arrow and some only have the
// ellipsis". Every screen used to declare its own chrome, and across forty-odd
// screens the declarations had drifted into three behaviours — some offered only
// a back arrow, some only the menu, and a few reachable from BOTH the drawer and
// a Home tile offered the menu with no way back at all, so arriving from Home
// left you stranded.
//
// AppHeader now derives both from the navigator: back when there is somewhere to
// go back to, and the menu always. That rule only holds while no screen overrides
// it, and an override is one careless copy-paste away — so the build fails if a
// screen starts hand-declaring either again.
console.log('\n  Header consistency');
{
  const screenDir = path.join(__dirname, '..', 'apps', 'mobile', 'src', 'screens');
  const offenders = new Set();
  for (const f of fs.readdirSync(screenDir).filter((n) => n.endsWith('.tsx'))) {
    const src = fs.readFileSync(path.join(screenDir, f), 'utf8');
    // Only the <Screen …> props matter — AppHeader's own props ARE the override
    // mechanism and are allowed to exist.
    for (const m of src.matchAll(/<Screen\b[^>]*>/gs)) {
      if (/\b(canGoBack|showMenu)\b/.test(m[0])) { offenders.add(f); break; }
    }
  }
  if (offenders.size) {
    fail(`These screens hand-declare canGoBack/showMenu instead of letting AppHeader derive it: ${[...offenders].join(', ')}.`);
  } else {
    pass('No screen hand-declares its own header chrome — back and the menu are derived, so every screen behaves the same.');
  }

  const header = fs.readFileSync(path.join(__dirname, '..', 'apps', 'mobile', 'src', 'components', 'AppHeader.tsx'), 'utf8');
  if (!/canGoBack \?\? nav\.canGoBack\(\)/.test(header)) fail('AppHeader no longer derives the back arrow from the navigator.');
  else if (!/showMenu \?\? true/.test(header)) fail('AppHeader no longer offers the menu on every screen by default.');
  else pass('AppHeader derives the back arrow from the navigator and always offers the menu.');

  // The menu belongs on the LEFT, the side the drawer slides in from. A handle
  // on the right that opens a panel on the left makes the panel feel like it
  // came from nowhere — and it briefly was on the right here, so this is worth
  // pinning down rather than trusting to memory.
  const left = header.indexOf('styles.leftCluster');
  const menuIcon = header.indexOf('name="menu"');
  const titleAt = header.indexOf('styles.title');
  if (left === -1 || menuIcon === -1 || titleAt === -1 || menuIcon > titleAt) {
    fail('The menu button is no longer in the left-hand cluster, on the side the drawer opens from.');
  } else if (!/rightSpacer/.test(header)) {
    fail('The header no longer balances the left cluster, so the title is off-centre.');
  } else {
    pass('The menu sits on the left, the side the drawer slides in from.');
  }

  // Reported as: "the left hand menu is too far away from the left hand corner."
  // An empty back slot used to hold its width so the menu never moved between
  // screens; on a top-level screen that left the hamburger floating a finger's
  // width in from the corner with nothing beside it to explain the gap. The
  // leading control now sits at the leading edge, and the balancing spacer has
  // to be measured from what was actually drawn rather than assuming both.
  const cluster = header.slice(left, titleAt);
  if (/<View style=\{styles\.iconBtn\}\s*\/>/.test(cluster)) {
    fail('The header renders an empty icon-sized placeholder again, pushing the menu in from the left edge.');
  // The spacer is allowed to COLLAPSE on a narrow window — at a 195px layout
  // viewport it was eating 80 of the 179px available and leaving the title 19,
  // so "My Service Requests" rendered as "M." (WCAG 1.4.4). What it may not do
  // is stop matching the controls actually drawn when there is room for it.
  } else if (!/width: (?:tight \? 0 : )?\(back \? 40 : 0\) \+ \(menu \? 40 : 0\)/.test(header)) {
    fail('The right-hand spacer no longer matches the controls actually rendered, so the title is off-centre.');
  } else {
    pass('Whichever control comes first sits at the leading edge, and the title stays centred on the screen.');
  }
}

// ---------------------------------------------------------------------------
// Dead ends: a spinner that outlives the request behind it
// ---------------------------------------------------------------------------
// Reported as: "it just sits there loading forever". Several screens guarded
// their whole body with `if (!thing) return <Screen><Loading/></Screen>`, and
// that early return sat ABOVE every path that renders the error banner. When
// the load failed, `thing` stayed null forever: the resident watched a spinner
// turn, with the reason already in a state variable nobody was rendering, and
// no way to retry or to tell that anything had gone wrong at all.
//
// The rule, in one sentence: a screen may only show a spinner while there is
// still something to wait for. Two shapes satisfy that, and this checks for
// either —
//   (a) the guard names the failure: `!venue && !error`, or the block renders
//       the error alongside the spinner (`{error ? <Banner/> : <Loading/>}`); or
//   (b) the flag the guard tests is cleared when the load fails — a
//       `setLoading(false)` in a `finally`, or a `catch` that sets the state to
//       an empty value — so the guard stops being true on failure by itself.
// A screen that satisfies neither will spin forever the moment the API is down.
console.log('\n  Loading states');
{
  const screenDir = path.join(ROOT, 'apps/mobile/src/screens');

  /** The text inside every catch(...) / .catch(e => {...}) / finally block. */
  function rescueCode(src) {
    const out = [];
    const re = /\b(?:catch\s*(?:\([^)]*\))?|finally)\s*/g;
    let m;
    while ((m = re.exec(src))) {
      const open = src.indexOf('{', m.index + m[0].length - 1);
      if (open < 0) continue;
      let depth = 0, j = open;
      for (; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') { depth--; if (!depth) { j++; break; } }
      }
      out.push(src.slice(open, j));
    }
    return out.join('\n');
  }

  const spinners = [];
  for (const f of fs.readdirSync(screenDir).filter((n) => n.endsWith('.tsx'))) {
    const src = fs.readFileSync(path.join(screenDir, f), 'utf8');
    const rescue = rescueCode(src);
    const guards = [];
    // `if (COND) return <Screen …> … <Loading` — the whole block is captured,
    // because the error may be rendered beside the spinner rather than named in
    // the condition.
    for (const m of src.matchAll(/\bif\s*\(([^)]*)\)\s*\{?\s*return\s*\(?\s*<Screen[\s\S]{0,700}?<Loading/g)) {
      guards.push({ kind: 'early return', cond: m[1], block: m[0], at: m.index });
    }
    // `{COND ? <Loading …` — the same bug written inline inside the screen body.
    for (const m of src.matchAll(/\{\s*([^?{}]{1,120}?)\s*\?\s*\(?\s*<Loading/g)) {
      guards.push({ kind: 'inline', cond: m[1], block: m[0], at: m.index });
    }
    for (const g of guards) {
      if (/error|msg/.test(g.block)) continue;                       // shape (a)
      const cleared = [...g.cond.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)]
        .map((x) => x[0])
        .filter((x) => !['null', 'undefined', 'true', 'false', 'length'].includes(x))
        .some((id) => rescue.includes(`set${id.charAt(0).toUpperCase()}${id.slice(1)}(`));
      if (cleared) continue;                                          // shape (b)
      const line = src.slice(0, g.at).split('\n').length;
      spinners.push(`${f}:${line} (${g.kind} on \`${g.cond.trim()}\`)`);
    }
  }
  if (spinners.length) {
    fail(`These screens show a spinner that a failed load never clears, and render no error beside it — the resident waits forever: ${spinners.join('; ')}.`);
  } else {
    pass('No screen shows a spinner a failed load would leave turning — every one either names the error or clears the flag it waits on.');
  }
}

// ---------------------------------------------------------------------------
// Cross-module links: never offer a door the council has closed
// ---------------------------------------------------------------------------
// A council switches a module off and the resident app removes its Home tile
// and its drawer entry — but SHORTCUTS BETWEEN screens were drawn regardless.
// "iWasteless Noticeboard" on Waste Bookings, "Report an issue" on a property,
// "Add a property" on three different rates screens, "…under My Account" in the
// notification settings: every one of them led into a module the council had
// hidden, where the endpoints refuse. A button that opens an error message is
// worse than no button, because the resident cannot tell whether the council
// switched it off or the app is broken.
//
// The rule checked here: a screen that can navigate into ANOTHER module's
// screen must consult that module's switch. It is a file-level check rather
// than a per-button one — the navigate is often behind a small helper, and the
// gate is often a card wrapping several buttons — but it catches the whole
// class of bug found in the audit, which was buttons drawn with no gate
// anywhere in the file at all.
console.log('\n  Cross-module links');
{
  const screenDir = path.join(ROOT, 'apps/mobile/src/screens');
  // Which module each route belongs to. Routes with no module (ChangePassword,
  // AddComment, NotificationSettings, StaffSignIn…) are always available and
  // need no gate.
  const ROUTE_MODULE = {
    Notifications: 'notifications',
    CouncillorRequests: 'councillor_requests', CouncillorRequestDetail: 'councillor_requests', NewCouncillorRequest: 'councillor_requests',
    // (There used to be an AiServiceRequest route here as well. It was a second
    //  door onto the same form and it is gone: the AI now runs inside
    //  NewServiceRequest, where the type it picks is on the screen.)
    ServiceRequests: 'service_requests', ServiceRequestDetail: 'service_requests', NewServiceRequest: 'service_requests',
    // Complaints, compliments and suggestions (CRM-02) are offered under the Service Requests switch.
    Complaints: 'service_requests', NewComplaint: 'service_requests', ComplaintDetail: 'service_requests',
    // The assistant (CRM-15) lodges requests, so it is offered under the same switch.
    Assistant: 'service_requests',
    FormsList: 'council_forms', DynamicScreen: 'council_forms',
    Consultations: 'consultations', ConsultationDetail: 'consultations', ConsultationSurvey: 'consultations',
    Permits: 'permits', ApplyPermit: 'permits', PermitDetail: 'permits',
    Appointments: 'appointments', RequestAppointment: 'appointments',
    Venues: 'venue_bookings', VenueSelection: 'venue_bookings', VenueDetail: 'venue_bookings', VenueAvailability: 'venue_bookings',
    NewVenueBooking: 'venue_bookings', VenueBookings: 'venue_bookings', VenueBookingDetail: 'venue_bookings',
    VenueFees: 'venue_bookings', EditVenueBooking: 'venue_bookings', BookSeveralSpaces: 'venue_bookings', TicketEvents: 'venue_bookings', TicketEvent: 'venue_bookings', MyTickets: 'venue_bookings', Programs: 'venue_bookings', MyPrograms: 'venue_bookings',
    // TicketsScreens.tsx holds all three ticket routes, so the file itself is in the module too.
    Tickets: 'venue_bookings',
    WasteBookings: 'waste_bookings', NewWasteBooking: 'waste_bookings', WasteBookingDetail: 'waste_bookings',
    WasteNoticeboard: 'waste_noticeboard',
    PayRates: 'rates', RatesHistory: 'rates', DirectDebit: 'rates', Hardship: 'rates',
    Properties: 'properties', PropertyDetail: 'properties', AddProperty: 'properties',
    Account: 'account',
  };
  // HomeScreen and the drawer do their own gating, over the whole tile/menu
  // list, so they are not checked here.
  const SELF_GATING = new Set(['HomeScreen.tsx']);
  const ungated = [];
  for (const f of fs.readdirSync(screenDir).filter((n) => n.endsWith('.tsx'))) {
    if (SELF_GATING.has(f)) continue;
    const src = fs.readFileSync(path.join(screenDir, f), 'utf8');
    const ownModule = ROUTE_MODULE[f.replace(/Screens?\.tsx$/, '')];
    for (const m of src.matchAll(/navigate\(\s*'([A-Za-z]+)'/g)) {
      const target = ROUTE_MODULE[m[1]];
      if (!target || target === ownModule) continue;
      if (src.includes(`isModuleOn('${target}')`)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      ungated.push(`${f}:${line} → ${m[1]} (module "${target}")`);
    }
  }
  if (ungated.length) {
    fail(`These buttons navigate into another module without checking whether the council has it switched on: ${ungated.join('; ')}.`);
  } else {
    pass('Every shortcut into another module is gated on that module being switched on.');
  }
}

// ---------------------------------------------------------------------------
// Consent: the resident sees the address they are about to publish
// ---------------------------------------------------------------------------
// Found in an isolation audit and confirmed as deliberate-but-undisclosed. When
// a resident lists items on the iWasteless reuse noticeboard, the listing
// carries an address — and where they chose one of their own properties, that
// address is the exact formatted address on the council's property register,
// published to every signed-in resident. The app never showed it to them, never
// said it would be published, and never said who could read it.
//
// This is not a leak: the giver chose to list, and a kerbside pickup genuinely
// needs an address to work, so the address stays. It is a CONSENT defect — a
// person cannot consent to a disclosure they have not been shown — and the fix
// is a preview of the exact published text, before the button that publishes it.
//
// Why assert it statically. The disclosure is a block of explanatory text with
// no behaviour behind it, which makes it the single easiest thing in this screen
// to lose: to a tidy-up ("this form is very long"), to a redesign, or to anybody
// who reads it as marketing copy rather than as the thing that makes the feature
// lawful to ship. Nothing else in the product would notice it had gone. So the
// build notices.
//
// The checks below are about SUBSTANCE rather than wording. What must survive is
// that the preview shows the address DERIVED THE SAME WAY THE SERVER DERIVES IT
// (waste.service.ts syncNoticeboard: COALESCE(property.formatted_address,
// booking.location_text)) — a preview showing a hard-coded string, or only the
// typed address while the server publishes the property's, would pass a
// looks-right review and still be a lie.
console.log('\n  iWasteless disclosure');
{
  const wasteForm = read(path.join(ROOT, 'apps/mobile/src/screens/NewWasteBookingScreen.tsx'));
  const board = read(path.join(ROOT, 'apps/mobile/src/screens/WasteNoticeboardScreen.tsx'));

  // 1. The address shown is derived from BOTH sources the server coalesces over.
  //    Missing the property branch is the exact bug being guarded: the typed
  //    address is the one the resident already knows about, and the property
  //    address is the one they do not.
  const deriver = (wasteForm.match(/function publishedAddress\([\s\S]*?\n\}/) || [''])[0];
  const derivesProperty = /properties\.find[\s\S]*?\.address/.test(deriver);
  const derivesTyped = /locationText/.test(deriver);

  // 2. It is actually rendered, gated on the opt-in, and fed by that function
  //    rather than by a placeholder.
  const rendered = /\{iwasteless && \(\s*<NoticeboardDisclosure/.test(wasteForm);
  const fedFromDeriver = /address=\{publishedAddress\(/.test(wasteForm);

  // 3. It says WHO can see it. An address shown without an audience is a
  //    confirmation screen, not a disclosure — the resident has to be able to
  //    tell "the council will see this" from "the neighbourhood will see this".
  const namesAudience = /every resident signed in/i.test(wasteForm);

  // 4. And the warning starts before the form: somebody pressing "List my items"
  //    on the board is looking at other people's addresses and has no reason to
  //    connect that to their own.
  const boardWarns = /collection address/i.test(board) && /signed in to the app/i.test(board);

  if (!deriver) {
    fail('NewWasteBookingScreen no longer derives the address an iWasteless listing will publish. The resident must be shown the exact text before they publish it — see waste.service.ts syncNoticeboard for where that text comes from.');
  } else if (!derivesProperty || !derivesTyped) {
    fail('The iWasteless preview no longer derives the published address from BOTH the chosen property’s registered address and the typed collection address, the way the server coalesces them. Showing only one of the two tells the resident something that is not true half the time.');
  } else if (!rendered || !fedFromDeriver) {
    fail('The iWasteless disclosure is no longer rendered on the booking form when the noticeboard option is on, or is no longer fed by publishedAddress(). A resident cannot consent to publishing an address they have not been shown.');
  } else if (!namesAudience) {
    fail('The iWasteless disclosure no longer says who can see the listing. An address with no audience beside it reads as a confirmation of the booking, not as a disclosure to the neighbourhood.');
  } else if (!boardWarns) {
    fail('WasteNoticeboardScreen no longer says that listing your own items publishes your collection address, so the first a resident hears of it is after they have left this screen.');
  } else {
    pass('Before publishing, a resident is shown the exact address, description, date and photo their iWasteless listing will carry, and who will be able to see it.');
  }
}

// ---------------------------------------------------------------------------
// Session and storage robustness
// ---------------------------------------------------------------------------
// Two failures that are invisible in development and constant in the field.
//
// 1. There was no 401 handler ANYWHERE in the resident app. A session expires
//    mid-use and every subsequent tap failed with the same message until the
//    resident worked out for themselves that the way out was My Account →
//    Sign out. The staff web app has always cleared the token and returned to
//    sign-in on a 401 (apps/web/src/api.ts); the resident app must too.
//
// 2. `expo-secure-store` has NO web implementation — its web build is
//    `export default {}` — and the shipped resident app IS the web build. Both
//    storage callers wrapped their SecureStore calls in `catch {}`, so on the
//    PWA the session was never persisted (a fresh sign-in on every reload) and
//    every draft save silently did nothing, which made the product's
//    draft-preservation guarantee a no-op in the app residents actually use.
//    Both must go through the fallback helper.
console.log('\n  Session and storage');
{
  const MOBILE = path.join(ROOT, 'apps/mobile/src');
  const client = read(path.join(MOBILE, 'api/client.ts'));
  const authCtx = read(path.join(MOBILE, 'auth/AuthContext.tsx'));
  const storage = read(path.join(MOBILE, 'util/storage.ts'));
  const draft = read(path.join(MOBILE, 'util/draft.ts'));

  if (!/res\.status === 401/.test(client) || !/setAuthToken\(null\)/.test(client)) {
    fail('The API client no longer clears the session on a 401 — an expired session leaves every screen failing with no way back to sign-in.');
  } else if (!/setUnauthorizedHandler/.test(client) || !/setUnauthorizedHandler/.test(authCtx)) {
    fail('The API client detects a 401 but no handler is installed, so nothing returns the resident to the sign-in screen.');
  } else {
    pass('An expired session is caught once in the API client, clears the saved token, and returns the resident to sign-in.');
  }

  if (!/localStorage/.test(storage)) {
    fail('util/storage.ts has no localStorage fallback — on the web build (which is what ships) SecureStore is a no-op, so nothing is ever saved.');
  } else if (/from 'expo-secure-store'/.test(draft) || /from 'expo-secure-store'/.test(authCtx)) {
    fail('AuthContext or util/draft still calls expo-secure-store directly; on the web build those calls do nothing, so the session and every draft are silently lost.');
  } else if (!/util\/storage/.test(draft) || !/util\/storage/.test(authCtx)) {
    fail('The session store and the draft store must both go through util/storage, which is the only place that knows SecureStore is unavailable on the web.');
  } else {
    pass('The session and the wizard drafts both persist on the web build, not just on a phone.');
  }
}

// ---------------------------------------------------------------------------
// Uploads: check the size before spending somebody's mobile data on it
// ---------------------------------------------------------------------------
// The server refuses an attachment over 8 MB. With no check on this side, the
// resident uploaded the whole file first — on a phone, on mobile data, watching
// a spinner — and was told afterwards. The picker is the single place the app
// takes a file, so the check belongs there and covers every caller.
console.log('\n  Uploads');
{
  const image = read(path.join(ROOT, 'apps/mobile/src/util/image.ts'));
  if (!/MAX_UPLOAD_BYTES/.test(image) || !/file\.size > MAX_UPLOAD_BYTES/.test(image)) {
    fail('util/image.ts no longer checks an attachment’s size before uploading it, so an oversized file is sent in full and refused by the server.');
  } else {
    pass('An oversized photo or document is refused before it is uploaded, not after.');
  }
}

// ---------------------------------------------------------------------------
// Progressive web app
// ---------------------------------------------------------------------------
// The resident app ships as a web build, and until this existed it was a web
// PAGE rather than an app: no manifest, no icons, no service worker. Android
// never offered to install it, iOS "Add to Home Screen" produced an unnamed
// iconless shortcut, and a resident with no signal got the browser's error page
// instead of the council's app.
//
// Every check below guards something that is invisible until it is too late —
// a manifest a browser silently rejects, an icon whose edges Android crops off,
// or the one that matters most: a service worker quietly keeping a copy of
// somebody's service requests on a shared phone.
console.log('\n  Progressive web app');
{
  const MOBILE = path.join(ROOT, 'apps/mobile');
  const PWA = path.join(MOBILE, 'pwa');

  // --- The assets exist, and they live OUTSIDE dist -------------------------
  // `expo export --output-dir dist` deletes and rewrites dist on every run. Any
  // PWA asset that lived in there would be one export away from vanishing with
  // nothing to notice, so "these files are not in dist" is itself the check.
  const required = [
    'sw.js', 'register.js', 'manifest.webmanifest', 'favicon.ico', 'icon.svg', 'make-icons.py',
    'icons/icon-192.png', 'icons/icon-512.png',
    'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png',
    'icons/apple-touch-icon-180.png', 'icons/favicon-32.png',
  ];
  const missing = required.filter((f) => !fs.existsSync(path.join(PWA, f)));
  if (missing.length) {
    fail(`The resident app cannot be installed: apps/mobile/pwa is missing ${missing.join(', ')}.`);
  } else {
    pass('The app icons, manifest and service worker all ship, and they live outside dist where an export cannot delete them.');
  }

  // --- The icons are the sizes they claim to be -----------------------------
  // A PNG's real width and height are in its IHDR chunk, bytes 16-24. A manifest
  // that promises 512x512 and delivers something else is rejected by Chrome as
  // uninstallable, and the only symptom is that the install prompt never appears.
  function pngSize(file) {
    const b = fs.readFileSync(file);
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  }
  const expected = [
    ['icons/icon-192.png', 192], ['icons/icon-512.png', 512],
    ['icons/icon-maskable-192.png', 192], ['icons/icon-maskable-512.png', 512],
    ['icons/apple-touch-icon-180.png', 180], ['icons/favicon-32.png', 32],
  ];
  const wrongSize = expected
    .filter(([f]) => fs.existsSync(path.join(PWA, f)))
    .map(([f, n]) => [f, n, pngSize(path.join(PWA, f))])
    .filter(([, n, s]) => !s || s.w !== n || s.h !== n);
  if (wrongSize.length) {
    fail(`These icons are not the size the manifest says they are: ${wrongSize.map(([f, n, s]) => `${f} claims ${n} is ${s ? s.w + 'x' + s.h : 'unreadable'}`).join('; ')}.`);
  } else {
    pass('Every icon is exactly the size the manifest declares, so a browser will accept the app as installable.');
  }

  // --- Maskable icons have their safe-zone padding --------------------------
  // Android crops a maskable icon to whatever shape the launcher uses and only
  // guarantees the centre 80% survives. A maskable icon drawn full-bleed gets
  // its edges sliced off — the classic "my icon has no corners" bug. The
  // generator answers this by drawing the mark smaller on the maskable variants,
  // and that difference is what must not be "tidied up" later.
  const gen = read(path.join(PWA, 'make-icons.py'));
  const anyFrac = (gen.match(/radius_frac=0\.22,\s*mark_frac=([0-9.]+)/) || [])[1];
  const maskFrac = (gen.match(/radius_frac=0\.0,\s*mark_frac=([0-9.]+)/) || [])[1];
  if (!anyFrac || !maskFrac || Number(maskFrac) >= Number(anyFrac) || Number(maskFrac) > 0.57) {
    fail('The maskable icons no longer carry their safe-zone padding — Android will crop the mark’s edges off on any launcher that is not a plain square.');
  } else {
    pass('The maskable icons keep the mark inside Android’s safe zone, so no launcher shape can crop it.');
  }

  // --- The manifest says what a browser needs to hear -----------------------
  let manifest = null;
  try { manifest = JSON.parse(read(path.join(PWA, 'manifest.webmanifest'))); } catch { /* reported below */ }
  if (!manifest) {
    fail('apps/mobile/pwa/manifest.webmanifest is missing or is not valid JSON, so nothing can be installed.');
  } else {
    const need = ['id', 'name', 'short_name', 'description', 'start_url', 'scope', 'display', 'orientation', 'theme_color', 'background_color', 'icons'];
    const absent = need.filter((k) => manifest[k] === undefined);
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const hasAny = icons.some((i) => /(^|\s)any(\s|$)/.test(i.purpose || 'any') && i.sizes === '512x512');
    const hasMask = icons.some((i) => /maskable/.test(i.purpose || '') && i.sizes === '512x512')
      && icons.some((i) => /maskable/.test(i.purpose || '') && i.sizes === '192x192');
    if (absent.length) {
      fail(`The web app manifest is missing ${absent.join(', ')} — without those a browser will not offer to install the app.`);
    } else if (manifest.display !== 'standalone') {
      fail(`The manifest asks for display "${manifest.display}" — an installed council app must open standalone, not in a browser tab.`);
    } else if (!hasAny || !hasMask) {
      fail('The manifest must declare BOTH a normal and a maskable 192 and 512 icon; without a maskable one Android draws the icon inside a white blob.');
    } else if (manifest.short_name.length > 12) {
      fail(`short_name "${manifest.short_name}" is ${manifest.short_name.length} characters and will be truncated under the icon on a home screen.`);
    } else {
      pass('The manifest carries everything a browser needs to install the app, with a short name that fits under the icon.');
    }
  }

  // --- THE PRIVACY RULE -----------------------------------------------------
  // This is the one check in this section that is not about polish. A cached
  // /api response is a copy of somebody's personal data sitting in a shared
  // browser profile, readable after they have signed out — and it is stale, so
  // it can also show a resident a record that has since been corrected. The
  // product's whole guarantee is that a resident sees only their own, current
  // information. The exclusion must therefore be the FIRST thing the fetch
  // handler does: a caching decision taken before it is a decision taken about
  // resident data.
  // Comments are stripped before the ORDER is measured. The rule being checked
  // is about which line of code runs first, and sw.js explains itself at length
  // — a paragraph mentioning respondWith() above the guard would otherwise read
  // as a cache decision taken before it, and fail a file that is correct.
  //
  // The WHOLE file goes through the shared stripper and the handler is sliced out
  // of the result, not the other way round: the stripper reads a whole file and
  // stops the suite on a fragment it cannot parse, and a fragment beginning at an
  // arbitrary offset can start inside a template literal. `codeKeepingLines`
  // keeps the output the same length as the input, so `sw`'s own offsets still
  // line up with it and every `indexOf` below means what it used to.
  const swRaw = read(path.join(PWA, 'sw.js'));
  const sw = codeKeepingLines(swRaw);
  const fetchIdx = sw.indexOf("addEventListener('fetch'");
  const body = fetchIdx > -1 ? sw.slice(fetchIdx) : '';
  const guardAt = body.indexOf('isNeverCacheable(url)');
  const firstCacheUse = Math.min(...['caches.open', 'caches.match', 'cache.match', 'cache.put', 'respondWith']
    .map((t) => { const i = body.indexOf(t); return i === -1 ? Number.MAX_SAFE_INTEGER : i; }));
  if (fetchIdx === -1) {
    fail('The service worker has no fetch handler — has apps/mobile/pwa/sw.js been rewritten?');
  } else if (!/p === '\/api' \|\| p\.startsWith\('\/api\/'\)/.test(sw)) {
    fail('The service worker no longer excludes /api from caching. This is a PRIVACY defect, not a caching preference: a cached resident record or list of service requests outlives the session and can be read by the next person to open the app.');
  } else if (guardAt === -1 || guardAt > firstCacheUse) {
    fail('The /api exclusion is no longer the FIRST decision in the service worker’s fetch handler — anything that inspects or writes the cache before it is deciding what to do with resident data before deciding whether it is allowed to.');
  } else if (!/p === '\/health'/.test(sw) || !/lgerp-config\.js/.test(sw)) {
    fail('The service worker must also refuse to cache /health (the liveness probe, which must never answer from a store) and /lgerp-config.js (which tells the app where the API is — a stale copy points it at yesterday’s address).');
  } else {
    pass('The service worker refuses to cache anything under /api, and does so before it touches the cache at all.');
  }

  // --- The stale-bundle trap ------------------------------------------------
  // The JS bundle's filename contains a content hash, so it changes on every
  // export. Two things follow, and getting either wrong pins every resident to
  // an old build with no way for a council to push them off it — which is worse
  // than shipping no service worker at all, because it is invisible and
  // permanent. Navigations must go to the network first (index.html is what
  // names the current bundle), and the precache list must not name the bundle.
  const navBlock = (sw.match(/req\.mode === 'navigate'[\s\S]*?\n  \}/) || [''])[0];
  const shellBlock = (sw.match(/const SHELL = \[[\s\S]*?\];/) || [''])[0];
  // "Network first" means the network is reached before the cache is CONSULTED
  // at all — not merely before the fallback. An early `cache.match` that returns
  // a hit is cache-first however much fetching follows it.
  const navFetch = navBlock.indexOf('fetch(req)');
  const navCache = Math.min(...['caches.open', 'caches.match', 'cache.match', '.match(']
    .map((t) => { const i = navBlock.indexOf(t); return i === -1 ? Number.MAX_SAFE_INTEGER : i; }));
  if (!navBlock || navFetch === -1 || navFetch > navCache) {
    fail('Navigations are no longer network-first in the service worker. Serving a cached index.html first pins residents to the bundle it names, forever — the worst failure this feature has.');
  } else if (/index-[0-9a-f]{8}/.test(shellBlock)) {
    fail('The service worker’s precache list names a content-hashed bundle. That filename changes on every export, so the list is wrong the moment anybody rebuilds.');
  } else if (!/discoverBundle/.test(sw)) {
    fail('The service worker no longer works out the current bundle from index.html, so a resident who visits once and then loses signal has a cached shell with no app to run.');
  } else {
    pass('A new build is picked up on the next load: navigations go to the network first, and the bundle is discovered from index.html rather than listed by hand.');
  }

  // --- Versioned cache, and the old ones actually go ------------------------
  if (!/const CACHE_VERSION = '[^']+'/.test(sw) || !/caches\.delete/.test(sw) || !/self\.clients\.claim/.test(sw)) {
    fail('The service worker must use a versioned cache, delete every cache that is not the current version on activate, and claim its clients.');
  } else {
    pass('The cache is versioned, older versions are deleted on activate, and one worker controls every open page.');
  }

  // --- Registration must be harmless when it cannot work -------------------
  // A service worker needs a secure context: https, or literally localhost. A
  // council on http://192.168.1.5:8081 gets none, and that is the default. So
  // the app has to be perfect without one, and the registration has to fail
  // silently — and honestly, because a council that believes it has offline
  // support and does not will find out at the worst possible moment.
  const reg = read(path.join(PWA, 'register.js'));
  if (!/isSecureContext/.test(reg) || !/serviceWorker' in navigator/.test(reg)) {
    fail('The service worker registration no longer checks for a secure context first, so it will throw on the plain-http address most councils actually use.');
  } else if (reg.indexOf('!secure') > reg.indexOf('!supported')) {
    fail('register.js reports "this browser does not support service workers" before it reports an insecure address. On http:// a browser REMOVES navigator.serviceWorker, so that order tells a council to update a browser that is perfectly fine.');
  } else if (!/console\.info/.test(reg) || /console\.error/.test(reg)) {
    fail('A registration that cannot work must say so once, quietly. An error in the console is how a working install gets reported as broken.');
  } else {
    pass('Registration is skipped silently and honestly where a service worker cannot run, and the app never depends on it having worked.');
  }

  // --- The tags are injected at SERVE time, never written into dist --------
  // Same reasoning as the runtime API config that already works this way: the
  // next `expo export` rewrites dist/index.html, so anything edited into it is
  // silently lost. This check is the only thing that would notice.
  const serve = read(path.join(MOBILE, 'serve.cjs'));
  const distIndex = path.join(MOBILE, 'dist', 'index.html');
  const injected = ['rel="manifest"', 'apple-mobile-web-app-capable', 'apple-touch-icon', 'theme-color', 'lgerp-pwa.js'];
  const notInjected = injected.filter((t) => !serve.includes(t));
  if (notInjected.length) {
    fail(`serve.cjs no longer injects ${notInjected.join(', ')} — without those an iPhone gets an unnamed, iconless shortcut that opens in a browser tab.`);
  } else if (serve.indexOf('CONFIG_TAG') > serve.indexOf('PWA_TAGS')) {
    fail('The PWA tags are injected before the runtime config script. The config must run first, so the app knows where the API is before anything else starts.');
  } else if (fs.existsSync(distIndex) && /rel="manifest"|lgerp-pwa\.js/.test(fs.readFileSync(distIndex, 'utf8'))) {
    fail('The PWA tags have been written into apps/mobile/dist/index.html. The next `expo export` deletes that file, so the work would silently disappear — inject them in serve.cjs instead.');
  } else {
    pass('The manifest, iOS and service-worker tags are injected when the page is served, so a re-export cannot drop them.');
  }

  // --- The service worker must be reachable at the ROOT --------------------
  // A worker's scope is the folder it is served from. Served at /pwa/sw.js it
  // could only ever control pages under /pwa/, which is to say nothing.
  if (!/SW_PATH = '\/sw\.js'/.test(serve) || !/application\/manifest\+json/.test(serve)) {
    fail('serve.cjs must serve the worker from the root path /sw.js (a worker served from a subfolder controls only that subfolder) and the manifest as application/manifest+json.');
  } else if (!/'Cache-Control': 'no-store'/.test(serve) || !/PWA_FILES\.sw[^)]*no-store/.test(serve)) {
    fail('sw.js must be served with Cache-Control: no-store. If the browser can answer its update check from the HTTP cache, a council can ship a fix and installed apps keep running the old worker.');
  } else if (!/Offline support/.test(serve)) {
    fail('serve.cjs no longer says on startup whether offline support is actually active. A council believing it has offline support when it does not is worse than knowing it does not.');
  } else {
    pass('The worker is served from the root scope, uncached, and the server states plainly at startup whether offline support is really on.');
  }

  // --- The resident can see that they are offline --------------------------
  // Losing signal used to produce a screenful of identical failures and no
  // explanation of the one thing the resident could act on.
  const conn = read(path.join(MOBILE, 'src/util/connectivity.ts'));
  const bar = read(path.join(MOBILE, 'src/components/OfflineBar.tsx'));
  const appTsx = read(path.join(MOBILE, 'App.tsx'));
  const client = read(path.join(MOBILE, 'src/api/client.ts'));
  if (!/onLine === false/.test(conn) || !/serverUnreachable/.test(conn)) {
    fail('util/connectivity.ts must tell "you are offline" apart from "the server is not answering" — they need opposite words, and saying the wrong one makes a working product feel broken.');
  } else if (!/noteApiResult/.test(client)) {
    fail('The API client no longer reports transport failures to the connectivity layer, so the offline strip can never appear.');
  } else if (!/OfflineBar/.test(appTsx) || !/subscribeConnectivity/.test(bar)) {
    fail('The offline strip is not mounted in App.tsx, so it cannot appear on the sign-in screen — which is exactly where losing signal is most confusing.');
  } else {
    pass('A resident who loses signal sees one quiet, persistent strip that says so, on every screen, without blocking anything.');
  }
}

// ---------------------------------------------------------------------------
// Search affordances — ONE per screen
// ---------------------------------------------------------------------------
// Community Engagement shipped two screens, Participants and Event Search, each
// with a bespoke free-text search box and a Search button sitting DIRECTLY on
// top of the DataGrid's own per-column Filter row. Two boxes stacked on each
// other, disagreeing about what they searched, and behaving differently: the top
// one waited for Enter, the row below filtered as you typed.
//
// The rule that came out of it, and that this section enforces:
//
//   1. The DataGrid / EntityGrid column-filter row IS this product's search. It
//      is on every register, so it is the one searching behaviour staff have to
//      learn. A screen showing that row must NOT also carry a free-text "search
//      this list" box.
//   2. Where the dataset is too large to load and filter in the browser, the
//      search has to run in the database — and the answer is still that row, not
//      an exception to it. The screen supplies the control for each filter cell
//      (`GridCol.filterCell`, with DataGrid's `serverFiltered`) and wires it to
//      its own query, so the cells staff already know ARE the server search.
//      There used to be an exemption here — `filters={false}` deleted the row
//      and let the screen keep a band of controls above the grid instead — and
//      it is gone. It was defensible on the technical merits and it still
//      produced the one register that looked and worked unlike every other one,
//      which is what staff notice and what the product owner rejected. Twice.
//   3. Every search field applies as you type. A "Search" button beside a field
//      that already searches is a control that only confirms what has already
//      happened, and a screen that needs the button pressed next to a screen
//      that does not is the same inconsistency one level up.
//   4. A register's controls live IN the header band (or, for a scope control
//      that is not a column predicate, in the toolbar row beside Columns). Not
//      in a band of their own above the grid: that is the shape rule 2's
//      exemption produced, and it is the shape being kept out.
//
// A rule that lives only in a commit message is one that comes back, and this
// one is invisible in review: adding a search box to a screen looks like adding
// a feature. So it is asserted over the source, the same way the accessibility
// rules below are.
console.log('\n  Search affordances');
{
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  const webFiles = fs.readdirSync(WEB_SRC).filter((f) => /\.tsx$/.test(f));

  // Finding the end of a JSX tag needs a real scan, not a regex: an arrow
  // function in an attribute (`onChange={(e) => …}`) and a `//` comment inside
  // the tag both contain a ">" that is not the end of it. A regex that stops at
  // the first one truncates the tag and misses the attribute that matters.
  function tagEnd(text, start) {
    let i = start, depth = 0, quote = null;
    while (i < text.length) {
      const c = text[i];
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = null; }
      else if (c === '/' && text[i + 1] === '/') { const nl = text.indexOf('\n', i); if (nl < 0) return -1; i = nl; }
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) return i + 1;
      i++;
    }
    return -1;
  }
  // Comments have to come OUT before anything is looked for, and this is not
  // fussiness: the first version of this section was defeated by its own
  // explanation. EventSearch carried the words `filters={false}` in a comment
  // above the grid saying why the prop was there — so the check read the comment
  // as the prop, decided the screen had stood the rule down, and skipped it. A
  // guard that a sentence about the guard can switch off is not a guard. (The
  // prop is gone now; the lesson it taught this function is not.)
  // The stripper is the shared one (db/stripcomments.js), and it is the
  // LINE-PRESERVING variant because `from` below is a line number a person is
  // expected to go to.
  // Split a file into its top-level component blocks. A screen and the drawer it
  // opens are usually separate functions, so this keeps a customer picker inside
  // an edit form from being read as a search box over the list behind it.
  //
  // The WHOLE file is stripped before it is cut into blocks, not block by block
  // afterwards. That order matters twice over: a block sliced at a line boundary
  // can begin inside a block comment or a template literal, which the shared
  // lexer refuses to guess at; and a line that only LOOKS like the start of a
  // component because it is quoted in a comment no longer opens a block.
  function blocks(src) {
    const lines = codeKeepingLines(src).split('\n');
    const starts = [];
    lines.forEach((l, i) => { if (/^(export\s+)?(function|const)\s+[A-Za-z_]/.test(l)) starts.push(i); });
    starts.push(lines.length);
    const out = [];
    for (let s = 0; s < starts.length - 1; s++) {
      out.push({ name: (lines[starts[s]].match(/(?:function|const)\s+([A-Za-z_$][\w$]*)/) || [, '?'])[1], from: starts[s] + 1, text: lines.slice(starts[s], starts[s + 1]).join('\n') });
    }
    return out;
  }
  // A free-text box whose job is searching a list. Deliberately narrow:
  //  - a bare <input>, so the typeaheads and pickers that live INSIDE forms
  //    (<CustomerTypeahead placeholder="Search customers…">) are not caught —
  //    those name a record for a field, they do not filter the screen;
  //  - named "search" in the text a user or a screen reader actually gets, which
  //    is what makes it read as a second search rather than another form field;
  //  - not a date / number / checkbox, which are scope controls, not searches.
  //
  // Each hit carries whether it is the grid's OWN filter cell — a control the
  // screen handed to a column via `filterCell:` — because that is not a second
  // search box, it is the one search box, drawn where every other register draws
  // it. Rule 1 (never two of them) ignores those; rule 3 (applies as you type)
  // still holds them, since a Search button beside a filter cell is just as
  // inconsistent as one beside a box above the grid.
  function searchInputs(blockText) {
    const found = [];
    for (let i = blockText.indexOf('<input'); i >= 0; i = blockText.indexOf('<input', i + 1)) {
      const end = tagEnd(blockText, i);
      if (end < 0) continue;
      const tag = blockText.slice(i, end);
      if (/type=["']?(date|number|checkbox|color|file|radio|time|range)/.test(tag)) continue;
      if (!/(placeholder|aria-label)=["'][^"']*[Ss]earch/.test(tag)) continue;
      // An escape hatch, stated where the next reader is looking rather than in
      // a list kept somewhere else — the same convention as "a11y-ok:" below.
      if (/search-ok:/.test(tag)) continue;
      // `filterCell: (<input …>` / `filterCell: <input …>` — the control is
      // being handed to the header row, not rendered above it.
      const filterCell = /filterCell:\s*\(?\s*$/.test(blockText.slice(Math.max(0, i - 80), i));
      found.push({ tag: tag.replace(/\s+/g, ' ').slice(0, 90), filterCell });
    }
    return found;
  }

  // --- Rule 1 + 2: never a search box on top of a live filter row -----------
  const doubled = [];
  for (const f of webFiles) {
    const src = read(path.join(WEB_SRC, f));
    for (const b of blocks(src)) {
      if (!/<DataGrid|<EntityGrid/.test(b.text)) continue;
      const boxes = searchInputs(b.text).filter((x) => !x.filterCell);
      if (boxes.length) doubled.push(`${f}:${b.from} ${b.name}() — ${boxes[0].tag}`);
    }
  }
  if (doubled.length) {
    fail(`These screens put a free-text search box above a grid that already shows its per-column Filter row, so staff get two search fields stacked on each other that disagree about what they search:\n      ${doubled.join('\n      ')}\n      Delete the box and let the column filters do the searching. If the list is too big to filter in the browser, the box does not move above the grid — it moves INTO it: give the column a 'filterCell' wired to your query and pass 'serverFiltered' to the grid, the way EventSearch does. One search affordance per screen, and it is the header row on every register. (A picker inside a form that happens to say "Search" is not one: mark it with a "search-ok:" comment inside the tag.)`);
  } else {
    pass('No screen stacks a search box on top of a grid’s column-filter row — every register has exactly one place to type.');
  }

  // --- Rule 3: no Search button beside a field that already searches --------
  const buttons = [];
  for (const f of webFiles) {
    const src = read(path.join(WEB_SRC, f));
    for (const b of blocks(src)) {
      if (!searchInputs(b.text).length) continue;
      if (/>\s*Search\s*(…|\.\.\.)?\s*</.test(b.text)) buttons.push(`${f}:${b.from} ${b.name}()`);
    }
  }
  if (buttons.length) {
    fail(`These screens put a "Search" button next to a field that already searches as you type, so the button only ever confirms what has already happened — and it makes the screen behave differently from every other list in the product:\n      ${buttons.join('\n      ')}\n      Debounce the field (300ms is what the rest of the app uses) and delete the button.`);
  } else {
    pass('Every search field applies as you type; no screen makes staff press a button to search.');
  }

  // --- Rule 4: Event Search has NO control band above its header ------------
  // This is the specific defect, twice reported: Event Search grew a panel of
  // its own above the grid — a text box, a status select, a date range and a row
  // of type chips — while every other register put the same job in the header
  // row. The controls now live in the filter cells (and one scope checkbox in
  // the toolbar), so the screen's returned JSX is the <DataGrid> and nothing
  // else. That is the thing worth asserting: not "which controls exist", but
  // that none of them is rendered ABOVE the grid, because the band is what comes
  // back the moment somebody adds "just one filter" in a hurry.
  //
  // Reading the source rather than the screen is a real limitation — a control
  // band could in principle be smuggled in through a component this cannot see
  // — but every version of this defect so far has been written inline, right
  // here, which is exactly what this catches.
  {
    const evSrc = read(path.join(WEB_SRC, 'EventSearch.tsx'));
    const block = blocks(evSrc).find((b) => b.name === 'EventSearchScreen');
    if (!block) {
      fail('EventSearch.tsx no longer defines EventSearchScreen, so the rule that Event Search is presented like every other register has nothing left to hold on to.');
    } else {
      // The COMPONENT's own return, anchored to its indentation. A plain
      // indexOf('return (') lands on `return () => clearTimeout(h)` inside the
      // debounce effect, and everything after that includes the `columns` array
      // — so the filter cells would be read as controls rendered above the grid,
      // which is the exact opposite of what they are.
      const retAt = block.text.search(/\n {2}return \(/);
      const ret = retAt < 0 ? '' : block.text.slice(retAt);
      const grid = ret.indexOf('<DataGrid');
      // Everything the component renders before the grid. A control there is a
      // band above the header by definition — there is nowhere else for it to be.
      const above = grid < 0 ? '' : ret.slice(0, grid);
      const stray = ['<input', '<select', '<textarea', '<button'].filter((t) => above.includes(t));
      if (grid < 0) {
        fail('Event Search no longer renders a <DataGrid>. Its search IS that grid’s header row; without the grid the screen has to grow its own controls again, which is the defect this check exists to stop.');
      } else if (stray.length) {
        fail(`Event Search renders ${stray.join(', ')} above its <DataGrid> — a band of controls sitting on top of the register, which is exactly what was rejected twice. Every search control belongs in a column's \`filterCell\` (the header row, where every other register puts it); a scope control that is not a column predicate goes in 'toolbarExtra', beside the Columns button. Nothing renders between the toolbar and the header band.`);
      } else if (!/serverFiltered/.test(block.text) || (block.text.match(/filterCell:/g) || []).length < 4) {
        fail('Event Search has lost the server-wired filter cells. Its free text has to run in the database (it searches DESCRIPTION and the host organisation, neither of which is a column) and its results are capped — so filtering the rows already fetched would search a slice and report "no events match" about events that do. The cells must stay `filterCell:` controls on a `serverFiltered` grid.');
      } else {
        pass('Event Search is presented like every other register: no control band above the grid, and the header row IS the search — wired to the server.');
      }
    }
  }

  // --- The mechanism itself has to keep existing ----------------------------
  // Both halves of the rule depend on DataGrid: the filter row is what makes a
  // second box redundant, and `serverFiltered` + `filterCell` are what let a
  // screen whose search must run in the database keep using that row instead of
  // growing a band of its own. Without either, the checks above pass by accident
  // because there is nothing left to conflict with.
  const grid = read(path.join(WEB_SRC, 'DataGrid.tsx'));
  if (!/placeholder="Filter…"/.test(grid)) {
    fail('DataGrid has lost its per-column filter row. That row is the product’s search on every register — without it every list needs its own search box back, which is the defect this section exists to stop.');
  } else if (!/serverFiltered\??:\s*boolean/.test(grid) || !/filterCell\?:/.test(grid)) {
    fail('DataGrid no longer accepts `serverFiltered` / `GridCol.filterCell`, so a screen whose search must run in the database has no way to put that search in the header row — and is forced back into a band of its own controls above the grid.');
  } else if (/\bfilters\??:\s*boolean/.test(grid)) {
    fail('DataGrid has taken back a `filters` prop. That was the switch a screen used to delete its column row and keep a search panel above the grid instead; it is the shape the product owner rejected twice, and it must not be available as an easy way back to it.');
  } else {
    pass('DataGrid still owns the column-filter row, and a screen that searches server-side puts its query INTO that row rather than above it.');
  }
}

// ---------------------------------------------------------------------------
// Pill-button rows — the container is the component
// ---------------------------------------------------------------------------
// The row of pill buttons under a resident screen's title was hand-rolled in
// eleven screens, each with its own `actions: { flexDirection: 'row', gap: 8 }`.
// A row without `flexWrap` does not overflow VISIBLY in React Native Web: it
// silently clips whatever does not fit off the right edge. No scrollbar, no
// cut-off hint. On a 402px phone that hid Service Requests' third pill, "View
// Draft Requests", completely — a resident could not reach their own drafts and
// had no way to know the button existed. Two screens had added `flexWrap` by
// hand after somebody noticed; the other nine had not, which is what happens to
// a rule kept in eleven copies.
//
// So the container is now a component — PillRow in components/inputs.tsx — and
// wrapping is not a per-screen decision. This section holds that: a screen
// cannot go back to a bare <View> around its pills, and PillRow cannot quietly
// lose the wrapping that is its entire reason for existing.
//
// It is asserted rather than remembered because the defect is invisible in
// review AND on screen: a hand-rolled row looks perfectly fine right up until
// somebody adds the pill that no longer fits, on a phone nobody tested.
console.log('\n  Pill-button rows');
{
  const MOBILE_SRC = path.join(ROOT, 'apps/mobile/src');
  const SCREENS = path.join(MOBILE_SRC, 'screens');

  // --- PillRow still wraps ---------------------------------------------------
  // Everything below is only worth asserting while the shared row actually
  // wraps. If flexWrap goes, every screen inherits the clipping at once, and
  // the "nobody hand-rolls one" check passes while the app is broken.
  const inputs = read(path.join(MOBILE_SRC, 'components/inputs.tsx'));
  const pillRowStyle = (inputs.match(/\bpillRow:\s*\{([^}]*)\}/) || [, ''])[1];
  if (!/export function PillRow/.test(inputs)) {
    fail('components/inputs.tsx no longer exports PillRow. It is the only pill-button row the resident app has; without it every screen goes back to hand-rolling a container, which is how a button ends up clipped off the right edge with nothing on screen to say so.');
  } else if (!/flexWrap:\s*'wrap'/.test(pillRowStyle)) {
    fail('PillRow’s own style has lost flexWrap. That single property is the whole point of the component: without it the row clips its overflowing buttons off the right edge instead of moving them to a second line, and it does so silently — no scrollbar, no cut-off hint, just a button the resident cannot reach. Every screen inherits this at once.');
  } else {
    pass('PillRow still wraps, so a row of pills that outgrows the screen moves to a second line instead of hiding its own buttons.');
  }

  // Comments come out first, for the same reason as in the section above: the
  // header comment on PillRow itself contains an example of the very container
  // this check hunts for, and a guard that its own explanation can trip is not
  // a guard. The stripper is the shared one in db/stripcomments.js; a copy used
  // to live here, and a copy is how a fix to it misses a section.
  const stripComments = code;
  // Finding the end of a JSX tag needs a real scan, not a regex: an arrow
  // function in an attribute (`onPress={() => …}`) contains a ">" that is not
  // the end of the tag, and stopping at it truncates the tag.
  function tagEnd(text, start) {
    let i = start, depth = 0, quote = null;
    while (i < text.length) {
      const c = text[i];
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = null; }
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) return i + 1;
      i++;
    }
    return -1;
  }
  // Walk a screen's JSX keeping a stack of open elements, and report the
  // element each <PillButton> is sitting directly inside. A tag is only counted
  // where a tag can start — line start, or after whitespace/(/{/>/&&/? — so a
  // generic (`useState<Item[] | null>`) is not read as an open element and does
  // not corrupt the stack.
  function pillButtonParents(src) {
    const out = [];
    const stack = [];
    const re = /(^|[\s({>&|?:,])<(\/?)([A-Za-z][\w.]*)/g;
    let m;
    while ((m = re.exec(src))) {
      const at = m.index + m[1].length;
      const closing = m[2] === '/';
      const name = m[3];
      if (closing) {
        const gt = src.indexOf('>', at);
        if (gt < 0) break;
        if (stack[stack.length - 1] === name) stack.pop();
        re.lastIndex = gt + 1;
        continue;
      }
      const end = tagEnd(src, at);
      if (end < 0) break;
      if (name === 'PillButton') {
        const parent = stack[stack.length - 1];
        out.push({
          line: parent ? parent.line : src.slice(0, at).split('\n').length,
          parent: parent ? parent.name : '(nothing)',
          tag: parent ? parent.tag.replace(/\s+/g, ' ').slice(0, 80) : 'no enclosing element',
        });
      }
      if (src[end - 2] !== '/') stack.push({ name, tag: src.slice(at, end), line: src.slice(0, at).split('\n').length });
      re.lastIndex = end;
    }
    return out;
  }

  // --- Nobody hand-rolls a pill row -----------------------------------------
  const handRolled = [];
  for (const f of fs.readdirSync(SCREENS).filter((n) => /\.tsx$/.test(n))) {
    const src = stripComments(read(path.join(SCREENS, f)));
    if (!/<PillButton/.test(src)) continue;
    for (const p of pillButtonParents(src)) {
      if (p.parent === 'PillRow') continue;
      // One line per offending container, not per button in it.
      const entry = `${f}:${p.line} — pills sit directly inside ${p.tag}`;
      if (!handRolled.includes(entry)) handRolled.push(entry);
    }
  }
  if (handRolled.length) {
    fail(`These screens put their pill buttons in a container of their own instead of PillRow:\n      ${handRolled.join('\n      ')}\n      A hand-rolled row is how "View Draft Requests" became unreachable on a 402px phone: a row without flexWrap does not overflow visibly in React Native Web, it clips the buttons that do not fit off the right edge with no scrollbar and no hint that anything is missing — so the screen looks correct and the resident simply cannot get to the button. Wrap the pills in <PillRow> from ../components/inputs (pass style={{ marginBottom: … }} if this screen genuinely needs a different gap below the row) and delete the leftover row style.`);
  } else {
    pass('Every pill button in the resident app sits inside the shared PillRow, so no screen can ship a row that clips its own buttons out of reach.');
  }
}

// ---------------------------------------------------------------------------
// Register chrome — one band, one rule
// ---------------------------------------------------------------------------
// Every register in the product draws the same block at the top of its table: a
// row of column labels, and under it a row of filter boxes. Four separate pieces
// of code used to draw it — DataGrid, EntityGrid, and hand-rolled copies in
// PropertyScreen and RatesScreen — and they agreed on nothing in particular. The
// visible result was a register fenced in by four horizontal rules in ninety
// vertical pixels (under the toolbar, under the labels, under the filters, and a
// paler `box-shadow` painted on the same edge as one of them, which is what made
// Properties, Rates and Assets draw a doubled 2px line), and a filter row pinned
// at a literal `top: 31` that rode up over the column labels the moment a
// sortable register was scrolled.
//
// The settled treatment is one quiet band closed by ONE hairline, drawn in ONE
// place: GridChrome.tsx. None of that is visible in a diff — a screen that adds
// its own <thead> looks like a screen doing its job, and a literal pixel offset
// looks like a considered value right up until somebody changes a font size. So
// the shape is asserted here rather than remembered.
console.log('\n  Register chrome');
{
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  const webFiles = fs.readdirSync(WEB_SRC).filter((f) => /\.tsx$/.test(f));
  // Comments come out first, for the same reason as in the two sections above:
  // this file's own explanations quote the very patterns the checks hunt for,
  // and a guard its own explanation can trip is not a guard. The stripper is the
  // shared one in db/stripcomments.js; a copy used to live here.
  const stripComments = code;
  const ui = stripComments(read(path.join(WEB_SRC, 'ui.ts')));
  const gridChrome = stripComments(read(path.join(WEB_SRC, 'GridChrome.tsx')));

  /** The style object a token names, following `th: TH` through to `const TH = {…}`. */
  /* Since styling S4 the tokens are classes in components.css (one per old S
     key). When ui.ts no longer carries a style object for a name, the class
     is read instead, with its declarations written the way the object wrote
     them (border-bottom as borderBottom) so every check below reads either. */
  const COMPONENT_CSS = read(path.join(WEB_SRC, 'styles', 'components.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  const TOKEN_CLASS = { th: 'lg-th', filterTh: 'lg-filter-th', thLastInHeader: 'lg-th--last', toolbar: 'lg-toolbar', toolbarRuled: 'lg-toolbar--ruled' };
  function classToken(name) {
    const cls = TOKEN_CLASS[name]; if (!cls) return null;
    const m = COMPONENT_CSS.match(new RegExp(`(?:^|\\n)\\.${cls.replace(/-/g, '\\-')}\\s*\\{([^}]*)\\}`));
    return m ? m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
  }
  function token(name) {
    if (!/\bexport const S\b/.test(ui)) return classToken(name);
    const direct = ui.match(new RegExp(`\\n\\s*${name}:\\s*\\{([^\\n]*)\\}`));
    if (direct) return direct[1];
    const alias = ui.match(new RegExp(`\\n\\s*${name}:\\s*([A-Za-z_$][\\w$]*)\\s*,`));
    if (alias) {
      const decl = ui.match(new RegExp(`const ${alias[1]}[^=]*=\\s*\\{([^\\n]*)\\}`));
      if (decl) return decl[1];
    }
    const spread = ui.match(new RegExp(`\\n\\s*${name}:\\s*\\{\\s*\\.\\.\\.([A-Za-z_$][\\w$]*)\\s*,([^\\n]*)\\}`));
    if (spread) {
      const decl = ui.match(new RegExp(`const ${spread[1]}[^=]*=\\s*\\{([^\\n]*)\\}`));
      return (decl ? decl[1] : '') + ',' + spread[2];
    }
    return null;
  }

  // --- One piece of code draws the register header --------------------------
  // A screen that writes its own header + filter <thead> is a fifth chrome
  // family: it will pin its filter row somewhere of its own choosing, colour its
  // filter cells to its own taste, and stop matching the rest of the product the
  // first time anything here changes. (A two-row header with no filter boxes —
  // a grouped header like Waste's Annual Parameters — is a different thing and
  // is left alone.)
  if (!/export function RegisterHead/.test(gridChrome) || !/export function RegisterScroll/.test(gridChrome)) {
    fail('GridChrome no longer exports RegisterHead / RegisterScroll. They are the ONE piece of code that draws a register’s header band and its scroll box; without them every register goes back to writing its own <thead>, which is how the product ended up with four of them that agreed on nothing.');
  } else {
    const rolled = [];
    for (const f of webFiles) {
      if (f === 'GridChrome.tsx') continue;
      const src = stripComments(read(path.join(WEB_SRC, f)));
      let i = src.indexOf('<thead');
      while (i >= 0) {
        const end = src.indexOf('</thead>', i);
        const seg = end < 0 ? src.slice(i) : src.slice(i, end);
        const rows = (seg.match(/<tr[\s>]/g) || []).length;
        const hasFilterCells = /S\.filterTh|placeholder="Filter/.test(seg) || /aria-label=\{?`?Filter by/.test(seg);
        if (rows > 1 && hasFilterCells) rolled.push(`${f}:${src.slice(0, i).split('\n').length}`);
        i = src.indexOf('<thead', i + 1);
      }
    }
    // The filter header CELL is the giveaway even where the <thead> is built
    // some other way, so the token itself is fenced to the shared component.
    const strayToken = [];
    for (const f of webFiles) {
      if (f === 'GridChrome.tsx') continue;
      if (/S\.filterTh/.test(stripComments(read(path.join(WEB_SRC, f))))) strayToken.push(f);
    }
    if (rolled.length || strayToken.length) {
      fail(`These screens draw a register header + filter row of their own instead of using <RegisterHead> from GridChrome:\n      ${[...new Set([...rolled, ...strayToken])].join('\n      ')}\n      That is how the product came to have four different register headers: two of them pinned the filter row at a literal top:31, one at a CSS top:30px and one pinned nothing, and the filter cells were #fbfbfc in some and #fff in others — so a fix applied to one register was a fix applied to one register. Describe the columns to <RegisterHead cols={…} /> (each column supplies its own filter control) and let the shared component draw the band, the single closing rule and the sticky offsets.`);
    } else {
      pass('One component draws every register header, so a fifth chrome family cannot appear by someone writing another <thead>.');
    }
  }

  // --- Exactly one rule closes the header block ------------------------------
  // The band is `th` + `filterTh` together. If BOTH carry a bottom border the
  // register gets a rule through the middle of its own header; if NEITHER does,
  // the header and the data run into each other.
  const th = token('th'), filterTh = token('filterTh'), thLast = token('thLastInHeader');
  if (th == null || filterTh == null || thLast == null) {
    fail('One of the register header tokens (th, filterTh, thLastInHeader) has gone from ui.ts. All three are needed: `th` is a column label with a filter box under it, `filterTh` is that filter box’s cell and carries the rule that closes the band, and `thLastInHeader` is the label row where there is no filter row beneath it and it has to close the band itself.');
  } else if (/borderBottom/.test(th)) {
    fail('S.th has a borderBottom again, so a register now draws TWO rules in its header — one under the column labels and one under the filter boxes — and the label stops reading as the caption of the box beneath it. The label row and the filter row are one band; only the LAST row of that band draws a rule.');
  } else if (!/borderBottom/.test(filterTh)) {
    fail('S.filterTh has lost its borderBottom, which was the ONE rule closing the register header block. Without it the header band and the first row of data run straight into each other.');
  } else if (!/borderBottom/.test(thLast)) {
    fail('S.thLastInHeader has lost its borderBottom. It is the token for a header row with no filter row beneath it (RegisterHead with filters={false}, or any plain table with a single header row), so it is the row that has to close the band — without it those tables have no rule under their headers at all.');
  } else {
    pass('The register header block carries exactly one rule, on the last row of the band.');
  }

  // --- Nothing is drawn above the band --------------------------------------
  const toolbar = token('toolbar');
  const indexHtmlChrome = read(path.join(ROOT, 'apps/web/index.html'));
  if (toolbar == null || /borderBottom/.test(toolbar)) {
    fail('S.toolbar has a borderBottom again. A register’s toolbar sits directly on top of the header band, so that rule lands within a few pixels of the band’s own — two lines saying the same thing. The band’s fill is what separates them. A toolbar that is NOT above a register (a tab strip, a scope bar over a roster) uses S.toolbarRuled, which states the rule explicitly.');
  } else if (/\.lg-gridwrap thead th\s*\{[^}]*box-shadow/.test(indexHtmlChrome)) {
    fail('`.lg-gridwrap thead th` paints a box-shadow again. It lands on the SAME edge as the header’s real border, one pixel paler, which is exactly the doubled 2px rule that Properties, Rates and Assets used to show under their filter rows. The border is the rule; there is nothing for a shadow to add.');
  } else if (!/thead tr:last-child th\s*\{[^}]*border-bottom/.test(indexHtmlChrome)) {
    fail('The `.lg-gridwrap thead tr:last-child th` rule is gone. It is what closes the header band automatically for a register table that has only a row of labels, so the degenerate case does not become a decision each screen makes and half of them forget.');
  } else {
    pass('Nothing is drawn above the header band, and no second rule is painted on top of the one that closes it.');
  }

  // --- The sticky offset is measured, never written down ---------------------
  // `.lg-sortbtn` carries `min-height: 24px` for WCAG 2.5.8, which makes a
  // sortable label row 43px — not the 31px the grids used to assume. Any literal
  // is wrong at some zoom level, font size or column width, so there must not be
  // one: GridChrome measures the label row into `--lg-head-h`.
  const stickyOffenders = [];
  for (const f of ['GridChrome.tsx', 'DataGrid.tsx', 'EntityGrid.tsx']) {
    const src = stripComments(read(path.join(WEB_SRC, f)));
    for (const m of src.matchAll(/top:\s*(\d+(?:\.\d+)?)/g)) {
      if (Number(m[1]) !== 0) stickyOffenders.push(`${f}: top: ${m[1]}`);
    }
  }
  const cssOffset = (indexHtmlChrome.match(/\.lg-gridwrap thead tr:nth-child\(2\) th\s*\{([^}]*)\}/) || [, ''])[1];
  if (stickyOffenders.length) {
    fail(`A register pins its filter row at a literal pixel offset again:\n      ${stickyOffenders.join('\n      ')}\n      There is no correct constant here. A sortable column label is a real button carrying .lg-sortbtn { min-height: 24px } for WCAG 2.5.8, so the label row is 43px where the columns can be sorted and around 31px where they cannot — and it changes again with browser zoom, with the user’s font size, and with a label long enough to wrap. Written down as 31, the filter row rode 12px UP over the column labels the moment a register scrolled: it clipped them and covered the rule between them. Measure the label row instead (GridChrome’s ResizeObserver publishes it as --lg-head-h) and pin with top: var(--lg-head-h).`);
  } else if (!/var\(--lg-head-h/.test(cssOffset) || !(/var\(--lg-head-h/.test(gridChrome)
    || (/lg-grid-filter-th/.test(gridChrome) && /th\.lg-grid-filter-th\s*\{[^}]*var\(--lg-head-h/.test(read(path.join(WEB_SRC, 'styles', 'components.css')))))) {
    fail('The pinned filter row no longer reads its offset from --lg-head-h. That custom property is the MEASURED height of the column-label row above it; without it the offset is a guess, and a guess puts the filter row on top of the labels at any zoom or font size the guess did not anticipate.');
  } else {
    pass('The pinned filter row derives its offset from the measured label row, so it stays under the labels at any zoom, font size or column set.');
  }
}

// ---------------------------------------------------------------------------
// The governance module's screens — the two things that must not slip
// ---------------------------------------------------------------------------
// Council Meetings (apps/web/src/Governance*.tsx) is the module where a UI
// mistake is not a UI mistake. Two of its rules are worth asserting over the
// source, because both are invisible in review and neither shows up on screen
// until the day it matters:
//
//   THE CONFIDENTIAL SPLIT. The API defines "public" in three SQL views, and
//   the anonymous /api/portal endpoints read nothing else — a confidential item
//   is not filtered out of those responses, it is not in the source they are
//   built from. The Public Record screen exists so a governance officer can see
//   what the council has actually published, and it is only that if it reads
//   those endpoints and no others. One staff-scoped call in that screen would
//   leave it looking identical while showing a closed-session item to whoever
//   opened it.
//
//   THE AI DRAFT (§8.1). `body` is what a person confirmed; `ai_draft` is what
//   a language model suggested. They are different columns on the server, the
//   publisher refuses while any draft is unconfirmed, and the screen has to
//   keep them different too. The regression that would undo all of it is one
//   line — `{item.body || item.aiDraft}` — written by somebody tidying up an
//   empty-looking card. It renders a machine's words in the place the record
//   goes, with a person's formatting and no mark on them, and nothing else in
//   the system would notice.
//
// Plus the two house rules, scoped to these files so the failure names the
// module rather than the whole app: no hand-rolled register header, and no
// brand-family hex.
console.log('\n  Council Meetings screens');
{
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  const GOV_FILES = fs.readdirSync(WEB_SRC).filter((f) => /^Governance.*\.tsx$/.test(f));
  // Comments out first, as everywhere else in this file: the governance sources
  // EXPLAIN these rules at length, and a guard its own explanation can trip is
  // not a guard. The stripper is the one shared lexer, db/stripcomments.js.
  const strip = code;

  // --- 0. The screens still exist ------------------------------------------
  if (GOV_FILES.length < 4) {
    fail(`The governance module's screens are missing (found ${GOV_FILES.length} of the expected Governance*.tsx files). Everything below asserts how those screens treat confidentiality and AI drafts; with the files gone the rules have nothing to hold on to.`);
  } else {
    pass(`The Council Meetings screens are present (${GOV_FILES.join(', ')}).`);
  }

  // --- 1. No hand-rolled register header ------------------------------------
  {
    const rolled = [];
    for (const f of GOV_FILES) {
      const src = strip(read(path.join(WEB_SRC, f)));
      if (/S\.filterTh/.test(src)) rolled.push(`${f} — uses the S.filterTh token directly`);
      let i = src.indexOf('<thead');
      while (i >= 0) {
        const end = src.indexOf('</thead>', i);
        const seg = end < 0 ? src.slice(i) : src.slice(i, end);
        if ((seg.match(/<tr[\s>]/g) || []).length > 1) rolled.push(`${f}:${src.slice(0, i).split('\n').length} — writes its own multi-row <thead>`);
        i = src.indexOf('<thead', i + 1);
      }
    }
    if (rolled.length) {
      fail(`A Council Meetings register draws its own header band instead of using <DataGrid> / <RegisterHead>:\n      ${rolled.join('\n      ')}\n      These six registers are new, and a new module is exactly where a fifth chrome family starts: it looks like a screen doing its job, and then Reports to Council has a filter row pinned somewhere of its own and a fix applied to every other register is a fix applied to every other register. Describe the columns to DataGrid and let GridChrome draw the band, the single closing rule and the sticky offsets — see the header comment in GridChrome.tsx.`);
    } else {
      pass('Every Council Meetings register uses the shared grid chrome, so the module cannot grow a register header of its own.');
    }
  }

  // --- 2. No brand-family hex in the governance screens ---------------------
  // The staff-wide sweep below (see "Council brand") carries EXEMPTIONS for the
  // files that legitimately hold a literal — a status colour, a chart series,
  // the fallback table in ui.ts. These files have none and are not going to:
  // everything brand-coloured in them is BRAND / BRAND_WASH / BRAND_TINT /
  // BRAND_CHIP / BRAND_EDGE, and the danger/warning/success colours are fixed
  // ON PURPOSE (a council whose brand is red must not get a warning strip that
  // reads as decoration). So the check here is absolute.
  {
    const BRAND_FAMILY = [
      '#0b5e56', '#26746c', '#0a534c', '#094943', '#27716a',
      '#f8fafa', '#eff5f4', '#eaf1f1', '#e2eceb',
      '#f7faf9', '#f2faf9', '#eef5f4', '#f3f8f7', '#eaf3f1', '#e2e8e7', '#dcece9',
    ];
    const offenders = [];
    for (const f of GOV_FILES) {
      const src = strip(read(path.join(WEB_SRC, f)));
      for (const hex of BRAND_FAMILY) {
        const n = (src.match(new RegExp(hex, 'gi')) || []).length;
        if (n) offenders.push(`${f}: ${hex} x${n}`);
      }
    }
    if (offenders.length) {
      fail(`A Council Meetings screen writes a brand-family colour as a hex literal:\n      ${offenders.join('\n      ')}\n      Agendas and minutes are the documents a council puts its name to, and this is the module a council is most likely to look at side by side with its own brand — so a panel that stays the supplier's teal on a navy council is visible exactly where it is least wanted. Use BRAND / BRAND_WASH / BRAND_TINT / BRAND_CHIP / BRAND_EDGE from ui.ts. If the colour is NOT the brand (a status, "this is late", "this is confirmed"), it belongs in the fixed semantic set at the top of GovernanceChrome.tsx, which is deliberately not brand-derived.`);
    } else {
      pass('No Council Meetings screen bakes in a brand-family hex; every brand colour resolves through the council’s own.');
    }
  }

  // --- 3. The public record reads ONLY the public endpoints -----------------
  {
    const apiSrc = strip(read(path.join(WEB_SRC, 'api.ts')));
    const wsSrc = strip(read(path.join(WEB_SRC, 'GovernanceWorkspace.tsx')));
    // `govPublic` in api.ts: every path in it must be an /api/portal route.
    const block = (apiSrc.match(/export const govPublic = \{[\s\S]*?\n\};/) || [''])[0];
    const paths = [...block.matchAll(/req\(`([^`]+)`/g)].map((m) => m[1]);
    const strayPaths = paths.filter((p) => !p.startsWith('/api/portal/'));
    // The screen itself: from `function PublicRecord` to the end of the file is
    // the public half of the workspace, and nothing in it may call the staff
    // client. (`gov.` with a word boundary — `govPublic.` is a different name.)
    const from = wsSrc.indexOf('function PublicRecord');
    const publicHalf = from < 0 ? '' : wsSrc.slice(from);
    const staffCalls = [...publicHalf.matchAll(/\bgov\.[a-zA-Z]+/g)].map((m) => m[0]);
    if (!block) {
      fail('api.ts no longer exports `govPublic`. It is the ONLY client the public-record screen may use: every one of its endpoints is anonymous and reads a public SQL view, which is what makes "this is what the public sees" true rather than a caption.');
    } else if (strayPaths.length) {
      fail(`\`govPublic\` in api.ts now calls something that is not a public portal route: ${strayPaths.join(', ')}. Every function in that object must read /api/portal/… — those endpoints are built from v_public_agenda_item, v_public_minute_item and v_public_resolution, in which a confidential item does not exist at all. A staff route in this object would return rows the public views exclude, to a screen whose whole claim is that it shows only what was published.`);
    } else if (from < 0) {
      fail('GovernanceWorkspace.tsx no longer defines PublicRecord. That screen is how a governance officer checks what the council actually published without taking anybody’s word for it; without it the confidential split can only be verified by reading SQL.');
    } else if (staffCalls.length) {
      fail(`The public-record screen calls the STAFF governance client: ${[...new Set(staffCalls)].join(', ')}. It must read \`govPublic\` and nothing else. A staff call returns what the signed-in officer may see — including, for a governance.confidential holder, closed-session items — while the screen still says "this is the public record", which is the one sentence on it that has to be true. If you need staff data, it belongs on one of the other five registers.`);
    } else {
      pass('The public-record screen reads only the anonymous portal endpoints, so it cannot show a confidential item as published.');
    }
  }

  // --- 4. An AI draft is never rendered as the minute ------------------------
  {
    const src = strip(read(path.join(WEB_SRC, 'GovernanceMinutes.tsx')));
    const chrome = strip(read(path.join(WEB_SRC, 'GovernanceChrome.tsx')));
    // The one-line regression: the draft used as a fallback for an empty body,
    // in either order, with `||` or `??`.
    const fallback = [
      /\bbody\b[^;{}\n]{0,60}(\|\||\?\?)[^;{}\n]{0,60}\baiDraft\b/,
      /\baiDraft\b[^;{}\n]{0,60}(\|\||\?\?)[^;{}\n]{0,60}\bbody\b/,
    ].filter((re) => re.test(src));
    const fenced = /<AiDraftBlock\s+draft=\{item\.aiDraft\}/.test(src);
    const guard = /hasUnconfirmedDraft\s*&&\s*\(\s*<AiDraftBlock/.test(src);
    const publishGate = /disabled=\{busy \|\| !!unconfirmedDrafts\.length/.test(src);
    const badge = /NOT CONFIRMED/.test(chrome);
    if (fallback.length) {
      fail('GovernanceMinutes.tsx falls back to the AI draft when the minute is empty (`body || aiDraft`, or the same thing reversed). That single line undoes §8.1: it renders wording no governance officer has read, in the place the confirmed record goes, formatted exactly like the record and with nothing on it to say where it came from — and it does so precisely on the items nobody has written yet, which are the ones most likely to be skimmed. An item with no minute says so, in words; the draft belongs in <AiDraftBlock>, beside the record, never in it.');
    } else if (!fenced || !guard) {
      fail('The unconfirmed AI draft is no longer fenced inside <AiDraftBlock> under the `hasUnconfirmedDraft` guard. That block is what makes a draft unmistakable — its own hatched region, its own heading for assistive technology, the badge, and the sentence saying a person still has to confirm it. Rendering `item.aiDraft` anywhere else in the card makes it one more paragraph of the minute.');
    } else if (!publishGate) {
      fail('The "Publish the draft minutes" button no longer refuses while `unconfirmedDrafts` is non-empty. The server still refuses with AI_DRAFT_UNCONFIRMED, so nothing unconfirmed can actually reach the public — but the officer then meets that refusal as an error after pressing Publish, instead of seeing which items are waiting and why before they press it, which is the difference between a workflow and a trap.');
    } else if (!badge) {
      fail('GovernanceChrome’s AI-draft badge has lost its "NOT CONFIRMED" wording. Colour alone is not the distinction — §8.1 turns on a governance officer never mistaking a draft for the record, and a reader who cannot see the amber has only those two words.');
    } else {
      pass('An AI draft stays in its own fenced block, is never substituted for the confirmed minute, and blocks publishing until a person confirms it.');
    }
  }

  // --- 5. The agenda's section headings come from the council, not from us ---
  // The order of business is the council's own. `property.agenda_section` is
  // configurable per meeting type, `label` is the wording that council adopted,
  // and GET /api/governance/running-order publishes it. The agenda screen
  // already loads that response — it uses `ordersBy` off it, on the very line
  // below the heading — so the label is right there to be used.
  //
  // It was not being used. GovernanceMeeting.tsx carried its own
  // `SECTION_LABEL` map of code → wording, and it was ALREADY WRONG on the data
  // we ship: the seeded `opening` section is "Opening of Meeting and
  // Acknowledgement of Country" and `apologies` is "Apologies and Applications
  // for Leave of Absence", while the map said "Opening" and "Apologies". The
  // printed business paper takes its headings from the database
  // (publishing.service.ts reads agenda_section.label into `sectionLabel`), so
  // the screen and the paper disagreed on EVERY agenda — and a council that
  // renamed a section, or added one of their own, got our wording or a bare
  // code where their order of business should be.
  //
  // This is the standing rule in this codebase stated once more: where the
  // client needs to know something the server decides, it asks. A list of the
  // server's values copied into a screen is a list that goes stale silently,
  // and this one shipped stale.
  {
    const src = strip(read(path.join(WEB_SRC, 'GovernanceMeeting.tsx')));
    // A map from section code to display wording, written down in the browser.
    // Two or more of the eleven shipped codes quoted as keys in one object is
    // the shape; a single code mentioned on its own (a conditional, an aria
    // string) is not.
    const CODES = ['opening', 'apologies', 'interests', 'confirmation', 'mayoral_minute',
      'notice_of_motion', 'question', 'report', 'late_item', 'confidential', 'closure'];
    const quotedKeys = CODES.filter((c) => new RegExp(`['"\`]?\\b${c}\\b['"\`]?\\s*:\\s*['"\`]`).test(src));
    // …and the positive half: the heading is resolved out of the running order.
    const readsServerLabel = /order\s*\.\s*find\s*\([\s\S]{0,80}?\.\s*code\s*===\s*code[\s\S]{0,60}?\)\s*\?\.\s*label/.test(src)
      || /sectionLabel\s*\(\s*order\s*,\s*code\s*\)/.test(src);
    if (quotedKeys.length >= 2) {
      fail(`GovernanceMeeting.tsx has a section code → heading map written into the browser again (${quotedKeys.join(', ')}). The order of business belongs to the council: property.agenda_section.label is what they adopted, GET /api/governance/running-order publishes it, and this screen already has that response in \`order\`. A copy here disagrees with the printed business paper — which does read the database — on every agenda, and shows our wording to a council that chose theirs. Resolve the heading with sectionLabel(order, code).`);
    } else if (!readsServerLabel) {
      fail('GovernanceMeeting.tsx no longer takes the agenda section heading from the running order the server published. Whatever it renders instead is either a constant or the raw code — and the raw code (`notice_of_motion`) in place of the council’s adopted heading is what a councillor would see on the agenda screen while the business paper printed the real wording.');
    } else {
      pass('The agenda’s section headings are read from the council’s own running order, so the screen and the printed business paper say the same thing.');
    }
  }
}

// ---------------------------------------------------------------------------
// The councillor's own screens in the resident app — the withheld closed session
// ---------------------------------------------------------------------------
// Until committee membership existed in the data model, every serving councillor
// could read the confidential pack of every published meeting, committees they do
// not sit on included. The ruling that closed it has three parts, and the THIRD
// is almost entirely this app's:
//
//   A councillor who is not a member sees the meeting LISTED, with the public
//   agenda, and a sentence saying they are not a member of that committee.
//
// Not a refusal, and not an invisible meeting. A councillor must always be able
// to tell WHICH of three things is true — they are not a member, the agenda is
// not published yet, or the meeting was cancelled — because an absence answers
// all three the same way and sends them to the governance team about the wrong
// one. The API answers 200 with the public half and a composed sentence, so the
// whole of the remaining risk is on this side: a client that renders that
// response as an error screen, or as an agenda that quietly comes up short, has
// not implemented the ruling no matter what the server did.
//
// Four things are asserted, each of them a way the ruling breaks silently.
console.log('\n  The councillor pack, and the closed session it may not hold');
{
  const MOBILE_GOV = 'apps/mobile/src/screens';
  const PACK = path.join(ROOT, MOBILE_GOV, 'CouncillorMeetingPackScreen.tsx');
  const LIST = path.join(ROOT, MOBILE_GOV, 'CouncillorMeetingsScreen.tsx');
  const ACCESS = path.join(ROOT, 'apps/mobile/src/auth/councillorAccess.ts');
  // Comments out first. Both of these files EXPLAIN these rules at length, and a
  // guard that can find its own subject described in the prose above it is a
  // guard that passes for ever. The stripper is the one shared lexer,
  // db/stripcomments.js — and it matters here more than anywhere: the copy that
  // used to sit on this line could not see past a function that opens with a
  // block comment, which is how CouncillorMeetingPackScreen.tsx is written, so
  // the confidential-pack rules were being asserted over a shortened file.
  const strip = code;
  const packSrc = strip(read(PACK));
  const listSrc = strip(read(LIST));
  const accessSrc = strip(read(ACCESS));

  // --- 1. The withheld state is a NOTICE, not an error and not a dead end ----
  // The two shapes that undo it. First, the sentence routed into the error
  // Banner or the not-entitled EmptyState, which turns "here is the public
  // agenda, and here is why the rest is not" into "you cannot see this". Second,
  // the agenda itself gated on entitlement, which leaves a councillor looking at
  // a meeting with no business on it at all — the thing that reads as a broken
  // app rather than as a membership they do not have.
  {
    const asError = /<Banner[^>]*kind="error"[^>]*>\s*\{[^}]*confidentialWithheld/.test(packSrc)
      || /<EmptyState[\s\S]{0,300}?confidentialWithheldReason/.test(packSrc);
    const agendaGated = /(mayReadConfidential|!\s*\w*\.?confidentialWithheld)[^;\n]{0,40}&&[^;\n]{0,40}items\s*\.\s*map/.test(packSrc)
      || /items\s*\.\s*map[\s\S]{0,40}mayReadConfidential/.test(packSrc);
    const rendersNotice = /<WithheldNotice\b/.test(packSrc);
    const passesServerSentence = /reason=\{[^}]*confidentialWithheldReason/.test(packSrc);
    if (!rendersNotice) {
      fail('CouncillorMeetingPackScreen.tsx no longer renders <WithheldNotice>. A councillor who is not a member of the committee then gets the public agenda with NOTHING saying the closed session exists and is not theirs — which is the one thing ruling 3 requires, and the failure is invisible because the screen looks complete.');
    } else if (asError) {
      fail('CouncillorMeetingPackScreen.tsx routes the withheld-confidential sentence into the error Banner or into an EmptyState. A councillor who is not a member of a committee is not being refused and has not hit an error: the public agenda is there, it is useful, and the notice sits beside it. An error screen or an empty state replaces the agenda with the explanation, which is ruling 3 inverted.');
    } else if (agendaGated) {
      fail('CouncillorMeetingPackScreen.tsx gates the agenda list on entitlement. It must not: when the closed session is withheld the server has already served the PUBLIC items in `items`, and hiding them as well leaves a councillor looking at a published meeting with no business on it — indistinguishable from a bug, which is exactly the confusion ruling 3 exists to stop.');
    } else if (!passesServerSentence) {
      fail('The withheld notice is no longer given the server’s own `confidentialWithheldReason`. That sentence names the committee and says who to ask, and it is composed in ONE place on purpose (apps/api/src/governance/councillor.service.ts, withheldReason) so that what a councillor reads is what the product decided. A wording written in the client is a second decision about that, taken where nobody will look for it.');
    } else {
      pass('A withheld closed session is a notice beside the public agenda, in the product’s own words, and never an error or an empty screen.');
    }
  }

  // --- 2. Both notices are live regions BEFORE they have anything to say -----
  // The same defect as the shared Banner, in a new place. These two arrive when a
  // fetch resolves; written `{pack.isCancelled && <CancelledNotice …>}` the
  // container and its first sentence mount together, so there was no region for
  // assistive technology to have been watching and a blind councillor is told
  // nothing at all about a cancellation or about half a meeting being absent
  // (WCAG 4.1.3). The components render an empty, zero-height container for
  // exactly this reason; a guard at the call site throws that away.
  {
    const gov = strip(read(path.join(ROOT, 'apps/mobile/src/components/governance.tsx')));
    const alwaysMounted = /const empty = !reason/.test(gov) && /styles\.noticeEmpty/.test(gov);
    const areLive = (gov.match(/aria-live="polite"/g) || []).length >= 2
      && (gov.match(/role="status"/g) || []).length >= 2;
    const guarded = [];
    for (const src of [['CouncillorMeetingPackScreen.tsx', packSrc], ['CouncillorMeetingsScreen.tsx', listSrc]]) {
      for (const m of src[1].matchAll(/(&&|\?)\s*<(WithheldNotice|CancelledNotice)\b/g)) {
        guarded.push(`${src[0]}: ${m[0].trim()}`);
      }
    }
    if (!alwaysMounted || !areLive) {
      fail(`components/governance.tsx: WithheldNotice / CancelledNotice no longer render an empty container when they have nothing to say, or no longer write their own role="status" and aria-live (empty container: ${alwaysMounted}, live: ${areLive}). react-native-web maps aria-* and little else reliably, and a region created together with its message is a region nothing was watching — so the sentence explaining why half a meeting is missing would be announced to nobody (WCAG 4.1.3).`);
    } else if (guarded.length) {
      fail(`These call sites guard a governance notice behind the very state it announces: ${guarded.join('; ')}. Written that way the live region does not exist until the message does. Render it unconditionally and pass the value through — it draws nothing while there is nothing to say.`);
    } else {
      pass('The withheld and cancelled notices are live regions mounted before they have anything to say.');
    }
  }

  // --- 3. The list marks all three cases, from the SERVER's answer -----------
  // A second copy of the entitlement rule in a screen is the copy that goes
  // stale: `packScope` and `mayReadConfidential` come off the row and are the
  // only test the app makes. Working membership out in the client — from a
  // committee member list, a mayor flag, anything — would be right on the day it
  // was written and wrong the first time the register changed. And cancelled
  // meetings are in this list now, so the list has to say so.
  {
    const usesServerScope = /\bpackScope\b/.test(listSrc) && /\bmayReadConfidential\b|\bpackScope\s*===\s*'public'/.test(listSrc);
    const showsCommittee = /\bcommitteeName\b/.test(listSrc);
    const showsCancelled = /\bisCancelled\b/.test(listSrc);
    const rederives = /isMayor|isDeputyMayor|committeeMembers?\b|\bisMember\b/.test(listSrc);
    if (!usesServerScope) {
      fail('CouncillorMeetingsScreen.tsx no longer marks which packs open in full from the server’s own `packScope` / `mayReadConfidential`. Those two columns come out of property.gov_may_read_pack — the same function the pack route calls — so the list and the pack cannot disagree. Anything else the list decides for itself can.');
    } else if (rederives) {
      fail('CouncillorMeetingsScreen.tsx works entitlement out for itself (a mayor flag, a member list). That is a second copy of the membership rule, in the place least likely to be updated when the rule changes: the Mayor being ex officio on every committee, and the Deputy Mayor NOT being, is one line of SQL and would become two definitions the moment this screen had an opinion. Read `packScope` off the row.');
    } else if (!showsCommittee) {
      fail('CouncillorMeetingsScreen.tsx no longer shows `committeeName`. Whose meeting it is decides whether the pack opens, so a list of "Committee Meeting" rows with no committee on them asks a councillor to guess at the only fact that matters.');
    } else if (!showsCancelled) {
      fail('CouncillorMeetingsScreen.tsx ignores `isCancelled`. Cancelled meetings are LISTED rather than filtered out, precisely so a councillor can tell a cancellation from a committee they are not a member of and from an agenda that is not published. A cancelled meeting drawn like any other is worse than one that was filtered out: it is a meeting they will turn up to.');
    } else {
      pass('The meetings list names the body that is meeting, marks which packs open in full, and says when a meeting was cancelled — all from the server’s own answer.');
    }
  }

  // --- 4. A pack is never written down, and entitlement is never remembered --
  // The pack screen holds no cache by deliberate decision (the long note at the
  // top of it), and this is that decision made mechanical. A cached pack is a
  // closed-session document sitting in browser storage on a shared home
  // computer, still there after the councillor's term has ended and after the
  // server would have started refusing it — and a pack cached while they WERE a
  // member of a committee is the one that outlives the membership.
  //
  // Entitlement is re-evaluated on every read server-side, on purpose. So the
  // app must not keep a per-meeting verdict either: the only thing
  // councillorAccess.ts may remember is "is this account a serving councillor at
  // all", which decides whether a menu entry is drawn and nothing else.
  {
    const STORE = /from '\.\.\/util\/(draft|storage)'|storeSet\(|saveDraft\(|localStorage|AsyncStorage|sessionStorage/;
    const persisted = [
      ['CouncillorMeetingPackScreen.tsx', packSrc],
      ['CouncillorMeetingsScreen.tsx', listSrc],
      ['auth/councillorAccess.ts', accessSrc],
    ].filter(([, src]) => STORE.test(src)).map(([f]) => f);
    const exported = /util\/download|Share\.|onShare|toDataURL/.test(packSrc);
    // The verdict, and nothing per meeting. A map or a set keyed by meeting id in
    // councillorAccess.ts is the shape to refuse.
    const perMeeting = /\b(packs?|meetings?|entitlements?|byMeeting|scopes?)\s*(:|=)\s*(new\s+(Map|Set)|\{\}|\[\])/.test(accessSrc);
    if (persisted.length) {
      fail(`These councillor screens now write to device storage: ${persisted.join(', ')}. A meeting pack is the last thing in this app that may be persisted — it is a closed-session document, the device is shared (the household tablet, the library terminal), and a stored copy outlives both the term and the committee membership that justified it. The pack is fetched fresh on focus and lives only in component state; closing the screen is the end of it. See the header comment in CouncillorMeetingPackScreen.tsx.`);
    } else if (exported) {
      fail('CouncillorMeetingPackScreen.tsx has grown a way to take the pack out of the app (a share, a download, a canvas export). It deliberately offers none: not because a determined person could not photograph the screen, but because the app must not be the thing that makes forwarding closed-session papers easy. util/download.ts exists and is deliberately not imported.');
    } else if (perMeeting) {
      fail('auth/councillorAccess.ts has started caching something per meeting. Entitlement is re-evaluated by the server on every single read, by design — the Mayor is added to a committee, a term ends, a register row is deactivated — and a per-meeting verdict remembered in the client is a stale answer to the one question this product cannot afford a stale answer to. The ONE thing it may keep is the session-wide "am I a serving councillor", which draws a menu entry and decides nothing.');
    } else {
      pass('No councillor screen writes a pack to the device, offers a way to send one on, or remembers a per-meeting entitlement.');
    }
  }

  /* --- 4b. The control that opens a report is a full-size target -----------
   *
   * Found by MEASURING the shipped bundle rather than by reading this file: the
   * "Show the report" toggle rendered 29 pixels high, while the document rows
   * directly beneath it are 44 and carry a long comment in this very screen
   * arguing why they must be. It cleared the 24-pixel WCAG 2.5.8 minimum the
   * budget above enforces, which is exactly why nothing said anything — a rule
   * set at the legal floor does not notice a control that is merely awkward, and
   * this is the control a councillor taps to read the report at all.
   *
   * Asserted on the STYLE rather than on a rendered number, because this suite
   * does not run a browser; the audit that found it did. minHeight is the only
   * thing that survives React Native Web, which ignores hitSlop.
   */
  {
    const toggle = (packSrc.match(/toggle:\s*\{[\s\S]*?\}/) || [''])[0];
    const minH = Number((toggle.match(/minHeight:\s*(\d+)/) || [, 0])[1]);
    if (!toggle) {
      fail('CouncillorMeetingPackScreen.tsx no longer has a `toggle` style. It is the control that opens a report on the meeting pack, and its size is the thing this check exists to hold at 44.');
    } else if (minH < 44) {
      fail(`The "Show the report" toggle on the meeting pack declares minHeight ${minH || 'nothing'}, so it renders about 29 pixels high — measured in the shipped bundle. The document rows immediately below it are 44 and this screen explains at length why. hitSlop will not fix it: react-native-web's Pressable ignores hitSlop, which is the whole reason that rule is written as a height. Set minHeight: 44.`);
    } else {
      pass(`The "Show the report" toggle on the meeting pack is at least ${minH} high, like the document rows under it, rather than the 29 it shipped at.`);
    }
  }

  // --- 5. A term that has ended is explained, not just obeyed ---------------
  // The probe settles 'refused' for an account whose term has ended, and the
  // drawer entry goes. That much is right — the endpoints would refuse anyway.
  // What was wrong was the silence: an account that had carried "My Meetings" for
  // four years signed in the morning after the term ended and simply had one
  // section fewer, which is indistinguishable from the app being broken, and the
  // one thing they could not do was find out which. Same defect as the missing
  // meeting: an absence that answers two questions the same way.
  {
    const header = strip(read(path.join(ROOT, 'apps/mobile/src/components/AppHeader.tsx')));
    const carries = /let refusal/.test(accessSrc) && /export function useCouncillorRefusal/.test(accessSrc);
    const shown = /useCouncillorRefusal\(\)/.test(header) && /councillorRefusal/.test(header);
    /* And never to an ordinary resident: their refusal is settled without a
       sentence, because they are not owed an explanation for a section that was
       never theirs and offering one would tell them it exists.
       The third argument is the SENTENCE and it has to be null on this branch.
       Written tolerantly on purpose: this read `settle(token, 'refused', null)`
       to the closing bracket, so adding a FOURTH argument to settle() — which
       0288 did, to record whether the account was flagged when the verdict was
       reached — failed a check about a sentence by changing something that is
       not the sentence. A guard that fires on an unrelated edit teaches people
       to stop reading it. */
    const residentTold = !/settle\(token, 'refused', null\s*[,)]/.test(accessSrc);
    if (!carries || !shown) {
      fail(`A serving councillor whose TERM HAS ENDED loses the governance drawer entry with nothing anywhere saying why (refusal kept: ${carries}, shown in the drawer: ${shown}). The server's own sentence arrives with the 403 and says what to do next; it belongs where the entry was. A section that vanishes overnight and explains nothing reads as a broken app, and the councillor cannot tell a lapsed term from a fault.`);
    } else if (residentTold) {
      fail('auth/councillorAccess.ts now hands an explanation to an account that was never flagged as a councillor. An ordinary resident must be told nothing at all here: the refusal for them is settled without a call and without a sentence, because explaining an area they may not enter is how they learn it exists.');
    } else {
      pass('A councillor whose term has ended is told why the governance section has gone, and an ordinary resident is told nothing about a section that was never theirs.');
    }
  }
}

// ---------------------------------------------------------------------------
// The other three councillor routes — a withheld record is still a record
// ---------------------------------------------------------------------------
// The pack and the meetings list were built with committee membership in mind.
// Three routes were not, because they predate it, and each of them was scoped by
// "this row is about me" — which is not the same question as "may I read this
// closed session":
//
//   request outcomes  returned the BODY of a confidential committee resolution
//                     and the TITLE of a confidential committee report to a
//                     councillor who had never been a member, including from
//                     agendas that had never been published.
//   voting history    kept serving a confidential resolution's body after a
//                     committee membership had been REVOKED, and served it to a
//                     councillor recorded as `excluded` from the item — the
//                     person who left the chamber.
//   interests         returned a confidential item's number AND title, which on
//                     a tender item is what the closure ground exists to protect.
//
// All three now withhold in SQL, so the string never leaves the database, and
// each withheld record arrives carrying the product's own sentence in
// `confidentialWithheldReason`. THAT IS THE HALF THAT CAN STILL GO WRONG HERE.
// The app rendered none of those sentences: every line was built as
// `[reference, title].filter(Boolean).join('. ')` and every body guarded with
// `{!!x.body && …}`, so a withheld record degraded to a bare citation with
// nothing whatever said about why. No leak — and nothing a councillor could read
// as anything but a broken product, which is the blank field this app is written
// to avoid and the thing that sends them to the governance team about a working
// system.
//
// Four things are asserted, each of them a way this breaks silently.
console.log('\n  Withheld closed-session records on the other three councillor screens');
{
  const MOBILE_GOV = 'apps/mobile/src/screens';
  const strip = code;                       // the one shared lexer, db/stripcomments.js
  const FILES = {
    outcomes: 'CouncillorRequestOutcomesScreen.tsx',
    votes: 'CouncillorVotingHistoryScreen.tsx',
    interests: 'CouncillorInterestsScreen.tsx',
  };
  const src = {};
  for (const [k, name] of Object.entries(FILES)) src[k] = strip(read(path.join(ROOT, MOBILE_GOV, name)));
  const govSrc = strip(read(path.join(ROOT, 'apps/mobile/src/components/governance.tsx')));

  // --- 1. The server's sentence is RENDERED, on every kind of record ---------
  // The one thing the API cannot do for this surface. The withholding is already
  // done; what is left is saying so, and a screen that says nothing is
  // indistinguishable from a screen with a bug in it. The sentence is composed in
  // ONE place (apps/api/src/governance/councillor.service.ts, withheldReason)
  // precisely so the product has one wording for this on all five routes, so it
  // is passed through and never re-written here. And it is a NOTICE, not an
  // error: nobody is being refused and nothing has failed, so it must not be
  // routed into the error Banner or an EmptyState, exactly as ruling 3 settled
  // for the pack.
  //
  // The outcomes screen is asked for THREE, because a request becomes a report, a
  // resolution and an action, each judged against its own meeting — and one of
  // the three quietly losing its notice is the regression that looks like nothing.
  {
    const component = /export function WithheldLine\b/.test(govSrc);
    const passes = (s) => (s.match(/reason=\{[^}]*confidentialWithheldReason/g) || []).length;
    const want = (k) => (k === 'outcomes' ? 3 : 1);
    const missing = Object.entries(FILES)
      .filter(([k]) => passes(src[k]) < want(k))
      .map(([k, name]) => `${name} (${passes(src[k])} of ${want(k)})`);
    const asError = Object.entries(FILES).filter(([k]) =>
      /<Banner[^>]*kind="error"[^>]*>\s*\{[^}]*confidentialWithheld/.test(src[k])
      || /<EmptyState[\s\S]{0,300}?confidentialWithheldReason/.test(src[k])).map(([, name]) => name);
    if (!component) {
      fail('components/governance.tsx no longer exports WithheldLine — the per-record form of WithheldNotice. Without it the three screens have nowhere to put the server’s sentence, and a withheld record goes back to being a citation with no explanation beside it.');
    } else if (missing.length) {
      fail(`These councillor screens no longer render the server’s \`confidentialWithheldReason\` on every kind of withheld record: ${missing.join('; ')}. The withholding happens in SQL and cannot be undone from here, so the only defect left is silence: the councillor gets a reference, a status, a resolution number, and not one word about why the rest is absent. The outcomes screen needs three — a report, a resolution and an action are judged against their own meetings and any one of them can be the withheld one.`);
    } else if (asError.length) {
      fail(`These screens route the withheld sentence into the error Banner or an EmptyState: ${asError.join(', ')}. A councillor who is not a member of a committee has not hit an error and is not being refused: the record is there, the citation on it is useful, and the notice sits beside it. Replacing the record with the explanation is ruling 3 inverted, and it was settled for the pack on exactly these grounds.`);
    } else {
      pass('All three screens render the product’s own withheld sentence, on every kind of record, as a notice beside the record rather than as an error.');
    }
  }

  // --- 2. The citation survives, and no line is left bare --------------------
  // What the server deliberately KEEPS on a withheld record is a citation with no
  // business in it: the reference, the resolution number, the item number, the
  // status, the due date, the assignee. It keeps them so a councillor can ring the
  // governance team about ONE PARTICULAR record rather than about "one of the
  // things you are not showing me", and so they can check their own voting record
  // is right at all.
  //
  // A citation printed on its own, in the place a title used to be, does not do
  // that job: `10.1` and `GOV-241` are not sentences, and a screen reader reading
  // one and stopping has told the councillor nothing. Each line must say what kind
  // of thing it is citing.
  {
    // Each screen works its visible line out into a NAMED const and renders
    // that, rather than building it inline — deliberately, because the accessible
    // name is derived from the same const. Written inline twice, a revert of the
    // visible line would leave the accessibility label intact and a guard looking
    // only for the citation would still pass while the screen showed a blank.
    // These four regexes therefore anchor on the const, which is the one thing
    // both the screen and the screen reader read.
    const wanted = [
      ['outcomes', /const reportLine\s*=\s*rep\.confidentialWithheld[\s\S]{0,120}\?[\s\S]{0,120}Report \$\{rep\.reference/, 'the report line'],
      ['outcomes', /const actionLine\s*=\s*a\.confidentialWithheld[\s\S]{0,120}\?[\s\S]{0,120}Action \$\{a\.reference/, 'the action line'],
      ['votes', /const itemLine\s*=\s*v\.itemTitle[\s\S]{0,160}\?[\s\S]{0,200}Item \$\{v\.itemNo/, 'the agenda item line'],
      ['interests', /const itemPart\s*=[\s\S]{0,200}d\.confidentialWithheld[\s\S]{0,120}\?[\s\S]{0,120}Item \$\{d\.itemNo/, 'the declared item line'],
    ];
    const rendered = [
      ['outcomes', /\{reportLine\}/, 'the report line'],
      ['outcomes', /\{actionLine\}/, 'the action line'],
      ['votes', /\{itemLine\}/, 'the agenda item line'],
      ['interests', /\{\[shortDate\(d\.meetingDate\), itemPart\]/, 'the declared item line'],
    ].filter(([k, re]) => !re.test(src[k])).map(([k, , what]) => `${FILES[k]}: ${what}`);
    const bare = wanted.filter(([k, re]) => !re.test(src[k])).map(([k, , what]) => `${FILES[k]}: ${what}`)
      .concat(rendered);
    // The interests screen has a third ending nothing else has, and getting it
    // wrong does not leave a blank — it prints something FALSE. A declaration made
    // for the whole meeting has no item to name; a declaration on an item whose
    // title is withheld has one. Written as
    // `[itemNo, itemTitle].join('. ') || 'Declared for the whole meeting'` a
    // withheld record falls through to the whole-meeting wording and tells a
    // councillor their own record says something it does not.
    const wholeMeeting = src.interests.indexOf('Declared for the whole meeting');
    const branched = src.interests.indexOf('confidentialWithheld');
    const conflated = wholeMeeting >= 0 && (branched < 0 || branched > wholeMeeting);
    if (bare.length) {
      fail(`These lines print the server’s citation with nothing saying what it is a citation FOR: ${bare.join('; ')}. On a withheld record the title is null, so \`[reference, title].filter(Boolean).join('. ')\` collapses to a bare \`GOV-241\` or \`10.1\` sitting where a title used to be — the blank field this app is written to avoid, and the shape a councillor reads as a defect. Name the thing ("Report GOV-241", "Item 10.1") and let the notice below say why the rest is absent.`);
    } else if (conflated) {
      fail('CouncillorInterestsScreen.tsx decides the item line without consulting `confidentialWithheld`, so a declaration whose item title is withheld falls through to "Declared for the whole meeting". That is not a blank, it is a false statement about the councillor’s own record: they declared an interest in one item, and the register now tells them they declared it over the whole meeting. The two endings are different facts and must be drawn differently.');
    } else {
      pass('Every withheld line names what it is citing, and a withheld item is never mistaken for a declaration made over the whole meeting.');
    }
  }

  // --- 3. An exclusion is not a vote they failed to cast ---------------------
  // `excluded` is the vote value a councillor is most likely to be asked about and
  // the one most easily read as a failure: they declared an interest and were
  // taken OUT of the count. It is their own act on their own record, so the server
  // serves `exclusionNote` whether or not what was resolved is withheld — and it
  // is the server's wording, for the same reason the withheld sentence is.
  //
  // The chip alone is not enough. `abstain` and `excluded` are drawn in the same
  // amber, so the difference between them would be carried by nothing at all
  // (WCAG 1.4.1), and the note is the only thing on the card that says an
  // exclusion was not a missed vote.
  {
    const rendersNote = /\bv\.exclusionNote\b/.test(src.votes);
    const ownWording = /excluded from this item|declared interest took you/i.test(src.votes);
    const saysTheWord = /excluded:\s*\{\s*label:\s*'Excluded/.test(src.votes);
    const distinct = ['abstain', 'absent', 'excluded'].filter((v) => !new RegExp(`\\b${v}:\\s*\\{`).test(src.votes));
    if (!rendersNote) {
      fail('CouncillorVotingHistoryScreen.tsx does not render `exclusionNote`. An `excluded` row then reads as a vote this councillor failed to cast, when in fact they declared an interest and were taken out of the count — and it is the row they are most likely to have to account for. The server composes that sentence precisely so it is said the same way everywhere.');
    } else if (ownWording) {
      fail('CouncillorVotingHistoryScreen.tsx has written its own sentence about what an exclusion means, rather than rendering the server’s `exclusionNote`. Same rule as the withheld sentence: one wording, decided once, in the API. A second one here is a second decision about what a councillor is told about their own record, taken where nobody will look for it.');
    } else if (!saysTheWord || distinct.length) {
      fail(`The five vote values are no longer said in words and kept apart (missing entries: ${distinct.join(', ') || 'none'}; 'Excluded' label present: ${saysTheWord}). \`excluded\`, \`abstain\` and \`absent\` are three different things to have done and share a colour on this screen, so merging any of them, or leaving the distinction to the tint, loses it entirely.`);
    } else {
      pass('An excluded vote says so in a word and is explained with the server’s own note, so it cannot be read as an abstention or a missing vote.');
    }
  }

  // --- 4. Nothing withheld is reconstructed, persisted or logged -------------
  // The pack screen holds no cache, offers no share and no export, by considered
  // decision (§4 above). These three carry the same material and must behave the
  // same way: the device is shared, and a response cached from a session when the
  // councillor WAS a member of the committee is the copy that outlives the
  // membership — which is the whole of what migration 0269 and this round were
  // about.
  //
  // And nothing may leave a trace of what was withheld. The string is not in the
  // response at all, so the only way to produce one is to invent it: a greyed-out
  // title, a character count, a truncated preview, or the API's sentence
  // paraphrased into a wording of the client's own.
  {
    const STORE = /from '\.\.\/util\/(draft|storage)'|storeSet\(|saveDraft\(|localStorage|AsyncStorage|sessionStorage/;
    const EXPORTS = /util\/download|Share\.|onShare|toDataURL|Clipboard/;
    const LOGS = /console\s*\.\s*(log|warn|error|info|debug|trace)/;
    const RECONSTRUCT = /\.(body|title|itemTitle|outcome)\s*\?\?\s*'|\.(body|title|itemTitle)\s*\.\s*(slice|substring|substr|length)\b/;
    // The server's sentence, re-typed. These two phrases are withheldReason's and
    // nothing else's, so finding them in a screen means a client has written its
    // own copy of the product's wording.
    const REWORDS = /not a member of the|ask the governance team if you believe/i;
    const hit = (re) => Object.entries(FILES).filter(([k]) => re.test(src[k])).map(([, n]) => n);
    const persisted = hit(STORE);
    const exported = hit(EXPORTS);
    const logged = hit(LOGS);
    const rebuilt = hit(RECONSTRUCT);
    const reworded = hit(REWORDS);
    if (persisted.length) {
      fail(`These councillor screens now write to device storage: ${persisted.join(', ')}. They carry closed-session material — a confidential resolution's body, a closed item's title — on a device that is shared (the household tablet, the library terminal), and a response stored while the councillor was still a member of the committee is a copy that outlives the membership the server would now refuse. Entitlement is re-evaluated on every read by design; a stored answer is the one thing that defeats that. These screens fetch on focus and live in component state, exactly like the pack.`);
    } else if (exported.length) {
      fail(`These screens have grown a way to take the record out of the app (a share, a download, a clipboard copy, a canvas export): ${exported.join(', ')}. The pack deliberately offers none, and these carry the same business. util/download.ts exists and is deliberately not imported on this surface.`);
    } else if (logged.length) {
      fail(`These screens log to the console: ${logged.join(', ')}. A console line on the councillor surface is a confidential resolution written into the browser's log, where it is read by whoever opens the tools on a shared machine and swept up by anything collecting them. Nothing on this surface is logged.`);
    } else if (rebuilt.length) {
      fail(`These screens derive something from a field the server withheld: ${rebuilt.join(', ')}. A length, a first line, a truncation or a substituted placeholder is a trace of business the councillor may not read, and the withheld field is null precisely so there is nothing to take one from. The citation the server kept is what stands in its place.`);
    } else if (reworded.length) {
      fail(`These screens contain the API's own withheld wording, re-typed: ${reworded.join(', ')}. withheldReason composes that sentence in one place so the product says this the same way on all five routes; a copy here drifts from it silently and is a second decision about what a councillor is told. Render \`confidentialWithheldReason\` as it arrives.`);
    } else {
      pass('None of the three screens caches, exports, logs, reconstructs or re-words a withheld record — the citation and the server’s sentence are all they hold.');
    }
  }
}

// ---------------------------------------------------------------------------
// The readiness checklist's "Fix this" — both directions
// ---------------------------------------------------------------------------
// The go-live checklist is the API's opinion about a council's data, and each
// finding names the screen that fixes it as a hash path (`#/admin/users`). The
// API cannot know this client's navigation — the staff app has never used hash
// routing — so App.tsx's `resolveFix` turns each target into real navigation,
// and deliberately returns null for one it does not know, because the checklist
// then shows no button at all. A dead "Fix this" is worse than none.
//
// That design only holds while the two lists agree, and NOTHING kept them
// agreeing. Add `fixHref: '#/waste/settings'` to a readiness item tomorrow and
// the item ships with no button — silently, on the one screen whose whole job
// is telling a council what is still wrong. It is the same shape of defect as a
// screen that offers what the server will not accept, pointed the other way:
// the server offers a destination the client cannot take.
//
// So: every target the API can emit must be resolvable here.
console.log('\n  Readiness checklist — every "Fix this" lands somewhere');
{
  const emitted = new Set();
  const apiSrc = read(path.join(ROOT, 'apps/api/src/migration/migration.readiness.ts'));
  // Both spellings the service uses: the literal at the item, and the shared
  // `const FIX = '#/…'` the identity group hoists out.
  for (const m of apiSrc.matchAll(/fixHref:\s*'(#\/[^']*)'/g)) emitted.add(m[1]);
  for (const m of apiSrc.matchAll(/const\s+FIX\s*=\s*'(#\/[^']*)'/g)) emitted.add(m[1]);

  const appSrc = read(path.join(ROOT, 'apps/web/src/App.tsx'));
  const resolved = new Set();
  const block = (appSrc.match(/const resolveFix[\s\S]*?\n  \};/) || [''])[0];
  for (const m of block.matchAll(/case\s*'(#\/[^']*)'/g)) resolved.add(m[1]);

  if (!emitted.size) {
    fail('No readiness fixHref targets were found in migration.readiness.ts at all. Either the checklist has stopped linking its findings to the screens that fix them, or this check has lost sight of where they are written — and an unlinked checklist item is a sentence telling an operator that something is wrong and leaving them to find the screen.');
  } else if (!resolved.size) {
    fail('App.tsx’s resolveFix no longer maps any hash target to navigation. Every "Fix this" button on the readiness checklist has just gone, because resolveFix returning null is how the checklist decides not to draw one.');
  } else {
    const orphans = [...emitted].filter((h) => !resolved.has(h));
    if (orphans.length) {
      fail(`The readiness checklist can emit ${orphans.length} fix target(s) the staff app cannot resolve: ${orphans.join(', ')}. Each is a finding that will show its sentence and NO "Fix this" button, on the one screen whose job is to tell a council what is still wrong before go-live. Add a case to resolveFix in App.tsx pointing at the screen that actually fixes it — or, if this build genuinely has no such screen, change the item to a target that exists rather than leaving the operator with a dead end.`);
    } else {
      pass(`Every one of the ${emitted.size} fix targets the readiness checklist can emit resolves to a real screen in the staff app.`);
    }
  }
}

// ---------------------------------------------------------------------------
// A menu item's permission must get you into the menu it lives in
// ---------------------------------------------------------------------------
// The sidebar is built in two layers: a GROUP is shown when its own guard
// passes, and an ITEM inside it is shown when the item's guard passes. Both are
// `can('…')` calls over the signed-in officer's permissions. If an item's
// permission is not among the ones the GROUP admits, then holding that
// permission and nothing else shows you nothing at all — the item is gated
// correctly and is still unreachable.
//
// That is not hypothetical. "Set Up Your Council" — the whole migration wizard —
// was gated on `migration.run`, deliberately and with a comment explaining why.
// The Administration group above it admitted admin.config, admin.users and
// admin.health, and NOT migration.run. So a cutover officer holding
// finance.view + migration.run (the role db/offsectest.js builds and calls "the
// person a council actually gives this to") signed in, was allowed by the API to
// open every migration route, and had no Administration menu at all. The wizard
// could not be reached. The staff app has no URL routing, so there was no deep
// link to fall back on either — the permission granted nothing.
//
// TWO EXEMPTIONS, and why neither is the same thing.
//
//   1. THE SAME FAMILY. Inside a module's own group an item is usually gated on
//      that module's edit permission — "New Property" on property.edit inside a
//      group guarded by property.view. Nobody is given edit on a register they
//      cannot view, so these are not orphans; they are the ordinary shape of a
//      module menu.
//
//   2. `admin.config` ON A "Configure Fields" ITEM. Eight module groups carry
//      one, and it is deliberately NOT in the group guard: the screen it opens
//      configures the fields OF THAT REGISTER, reached from inside it, and
//      configuring a register you may not look at is not a role anybody has. It
//      is also not a dead permission — admin.config opens the whole
//      Administration group on its own, so holding it always grants something
//      reachable, which is the property this check exists to protect.
//
// So the rule fires when an item's permission is in a DIFFERENT family from
// every permission the group admits AND is not one of those field-configuration
// items — which is exactly the shape the wizard bug had, and exactly the shape
// the next cross-cutting permission will have.
console.log('\n  Sidebar — every item permission gets you into its own group');
{
  /* Read once, through the LINE-PRESERVING variant of the one shared stripper, so
     that every offset below is an offset into the same text and a group's body can
     be sliced out of it without stripping the fragment separately. It used to be
     read raw and stripped twice over in two places, with the group pattern on line
     below carrying `(?:\/\/[^\n]*\n\s*)*` to skip the comments it was still
     seeing. Comments are gone before the pattern runs now, so that alternative
     asks for nothing — it is kept because it costs nothing and a stripper is a
     thing that can regress. */
  const src = codeKeepingLines(read(path.join(ROOT, 'apps/web/src/App.tsx')));
  const family = (p) => String(p).split('.')[0];
  /* ---- WHERE A GROUP'S LABEL AND PERMISSION LIVE NOW ----------------------
   * The menu used to open each section with its label and its permission
   * written out inline: `can('rates.view') && { label: 'Rates', el:
   * section('Rates', [ … ])`. That was one of THREE hand-written lists of
   * module names in the staff app — the menu's, the breadcrumb's and the
   * router's — and the drift between them is what apps/web/src/Modules.ts
   * exists to end. A section is now opened as
   *
   *     inMenu('rates') && { label: menu('rates'), el: section(menu('rates'), [
   *
   * so the label and the permission are READ FROM THAT TABLE, which is where
   * this check reads them from too. The property being asserted has not
   * changed at all: an item gated on a permission that does not also open the
   * group it lives in is an item nobody can reach. */
  const modsSrc = code(read(path.join(ROOT, 'apps/web/src/Modules.ts')));
  const table = new Map();
  for (const r of modsSrc.matchAll(/key:\s*'([a-z]+)',\s*menu:\s*'([^']*)',[\s\S]{0,600}?perm:\s*\[([^\]]*)\]/g)) {
    table.set(r[1], { menu: r[2], perms: [...r[3].matchAll(/'([^']+)'/g)].map((x) => x[1]) });
  }
  if (table.size < 25) {
    fail(`Only ${table.size} module rows could be read out of apps/web/src/Modules.ts, which is the one table the menu, the breadcrumb and the router all read their module names and permissions from. Either the table has been restructured or this check is now measuring nothing; fix the pattern rather than leaving a check that passes by finding no rows.`);
  }
  const groups = [];
  const re = /\n\s*(?:\/\/[^\n]*\n\s*)*inMenu\('([a-z]+)'\)\s*&&\s*\{\s*label:\s*menu\('[a-z]+'\),\s*el:\s*(?:section|moduleSection)\(/g;
  let m;
  while ((m = re.exec(src))) {
    const row = table.get(m[1]) || { menu: m[1], perms: [] };
    groups.push({ guard: row.perms.map((p) => `can('${p}')`).join(' || '), label: row.menu, at: m.index });
  }
  if (groups.length < 15) {
    fail(`Only ${groups.length} guarded sidebar groups were found in App.tsx, so this check has lost sight of the menu's shape and is no longer asserting anything. The menu is built as "inMenu('<key>') && { label: menu('<key>'), el: section(menu('<key>'), [ … ]) }", with the label and the permission read from apps/web/src/Modules.ts — if that changed, update the pattern here rather than leaving a check that passes because it matches nothing.`);
  } else {
    const orphans = [];
    for (let i = 0; i < groups.length; i++) {
      const body = src.slice(groups[i].at, i + 1 < groups.length ? groups[i + 1].at : src.length);
      const guardPerms = [...groups[i].guard.matchAll(/can\('([^']+)'\)/g)].map((x) => x[1]);
      const guardFamilies = new Set(guardPerms.map(family));
      for (const g of body.matchAll(/can\('([^']+)'\)\s*\?\s*\[([\s\S]{0,400}?)\]\s*:\s*\[\]/g)) {
        const [, it, items] = g;
        if (guardPerms.includes(it) || guardFamilies.has(family(it))) continue;
        // Exemption 2: a per-register "Configure Fields" screen — see above.
        if (it === 'admin.config' && /label:\s*'Configure Fields'/.test(items)) continue;
        const line = `${groups[i].label}: an item needs "${it}", but the group only admits {${guardPerms.join(', ')}}`;
        if (!orphans.includes(line)) orphans.push(line);
      }
    }
    if (orphans.length) {
      fail(`A sidebar item is gated on a permission that does not get anybody into the group it lives in:\n      ${orphans.join('\n      ')}\n      An officer holding only that permission sees no group, therefore no item, therefore nothing — while the API happily allows them everything the screen would have done. Add the permission to the group's own guard (the || list before "&& { label:"), so that granting it actually grants something. This app has no URL routing, so a hidden menu item is not reachable by any other means.`);
    } else {
      pass(`Every sidebar item's permission also opens the group it lives in, across all ${groups.length} groups — so granting a permission grants something reachable.`);
    }
  }
}

// ---------------------------------------------------------------------------
// The left menu has to reach BOTH ends of the window
// ---------------------------------------------------------------------------
// The sidebar is a full-height, non-scrolling flex column, and the menu list is
// the part that scrolls. What made a records officer report that "the left hand
// menu cuts off the top and the bottom" was that the list was the MIDDLE of
// three regions and got whatever the other two left over:
//
//   header  216px measured  logo, the council name in caps on its own line, a
//                           66px avatar disc, "Hi <name>", the role, and the
//                           search box, stacked and centred
//   list    flex: 1         the menu
//   footer   83px measured  a pinned strip with Change password / My security /
//                           Sign out
//
// On the 1366x768 laptop a council customer-service desk actually has, that is
// 299 of 768 vertical pixels — 39% of the window — spent on two blocks nobody
// navigates with. The menu began 216px down a full-height teal column and
// stopped 83px short of the bottom of it, with its scrollbar floating in the
// middle: cut off at the top, cut off at the bottom.
//
// Every check below is a piece of the shape that stops that coming back. None
// of them care what the header CONTAINS — that is a design question and it will
// change again — they care that the header is bounded, that the list takes
// everything else, that nothing is pinned under it, and that the controls and
// the semantics that were in the deleted footer are still there.
{
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  // JSX comments carry prose about the very things being asserted (this file's
  // own failure text is quoted in App.tsx), so they come out before matching or
  // the checks pass on the explanation instead of the code.
  //
  // The whole file goes through the shared stripper FIRST and the <nav> is cut
  // out of the result. The copy that used to sit here removed only the JSX
  // comment form, and it removed the braces with it — so a brace it swallowed
  // could leave the `{ }` balance of the slice wrong for the depth scan further
  // down. `codeKeepingLines` takes out every comment, leaves the braces that were
  // never part of one, and is the same length as the file, so `indexOf` below
  // still lands where it did.
  const app = codeKeepingLines(read(path.join(WEB_SRC, 'App.tsx')));
  const navOpen = app.indexOf('<nav className="lg-sidebar');
  const navEnd = app.indexOf('</nav>', navOpen);
  const navSlice = navOpen < 0 || navEnd < 0 ? '' : app.slice(navOpen, navEnd);

  if (!navSlice) {
    fail('Could not find the staff sidebar in App.tsx — it is written as `<nav className="lg-sidebar" …>` … `</nav>`. Either the menu has been restructured or this whole group of checks is now matching nothing and asserting nothing; fix the anchor rather than leaving checks that pass by finding no code.');
  } else {
    // --- the landmark and its name (WCAG 1.3.1, 2.4.1) --------------------
    // The app is 121 files with one <nav>. Without it — or without a name on
    // it — a screen-reader user has nothing to jump to and no way to tell the
    // main menu from any other list of links.
    if (!/aria-label="Main menu"/.test(navSlice)) {
      fail('The staff sidebar has lost `aria-label="Main menu"` on its <nav>. It is the ONE navigation landmark in the whole staff app: the skip link, the landmark rotor and every "jump to navigation" shortcut find the menu through it (WCAG 1.3.1, 2.4.1).');
    } else {
      pass('The staff sidebar is still a named <nav aria-label="Main menu"> landmark.');
    }

    // --- the nav column itself: it does not scroll, the list does ----------
    const navTag = navSlice.slice(0, navSlice.indexOf('>') + 1);
    // Inline or, since styling S5, as the lg-flex / lg-col utility classes.
    const hasClass = (tag, c) => new RegExp(`className="[^"]*\\b${c}\\b`).test(tag);
    /* Since the inline styles became classes (10 November), a property can be
       set by one of the tag's classes: their single-class rules count too. */
    const allCss = (() => { const out = []; const walk = (d) => { for (const f of fs.readdirSync(d)) { const q = path.join(d, f); if (fs.statSync(q).isDirectory()) walk(q); else if (f.endsWith('.css')) out.push(fs.readFileSync(q, 'utf8')); } }; walk(path.join(WEB_SRC, 'styles')); return out.join('\n'); })();
    const classDecls = (tag) => ((tag.match(/className=[{"`]+([^"`}]*)/) || [, ''])[1].split(/\s+/).filter(Boolean)
      .map((c) => [...allCss.matchAll(new RegExp(`(?:^|\\n)\\.${c.replace(/[-]/g, '\\-')}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';')).join(';'));
    const navIsColumn = (/display:\s*'flex'/.test(navTag) || hasClass(navTag, 'lg-flex')) && (/flexDirection:\s*'column'/.test(navTag) || hasClass(navTag, 'lg-col')) && (/overflow:\s*'hidden'/.test(navTag) || /overflow:\s*hidden/.test(classDecls(navTag)));
    if (!navIsColumn) {
      fail('The sidebar <nav> is no longer a non-scrolling flex column (display:flex + flexDirection:column + overflow:hidden). When the NAV scrolls instead of the list, the header has to be position:sticky to stay put, and a row scrolled or TABBED past then goes underneath it — measured at zero visible pixels, which is WCAG 2.4.11 Focus Not Obscured and leaves the covered rows failing 2.5.8 Target Size too.');
    } else {
      pass('The sidebar is a non-scrolling flex column, so no menu row can pass underneath the header.');
    }

    // --- the list is the region that grows -------------------------------
    // `flex: 1` alone is not enough and never was: a flex child will not
    // shrink below its content unless it is also told `minHeight: 0`, so
    // without it the list grows straight through the bottom of the nav and
    // takes the scrollbar off the bottom of the window with it.
    const listOpen = navSlice.search(/className="lg-navlist[ "]/);
    const listTagEnd = navSlice.indexOf('>', listOpen);
    const listTag = listOpen < 0 ? '' : navSlice.slice(navSlice.lastIndexOf('<', listOpen), listTagEnd + 1);
    if (!listTag) {
      fail('The scrolling menu list (`className="lg-navlist"`) is gone from the sidebar. It is also the hook the narrow-viewport reflow rules in index.html reach for, so losing it breaks WCAG 1.4.10 as well.');
    } else if (!(/flex:\s*1/.test(listTag) || hasClass(listTag, 'lg-flex-1')) || !(/minHeight:\s*0/.test(listTag) || /min-height:\s*0/.test(classDecls(listTag))) || !(/overflowY:\s*'auto'/.test(listTag) || /overflow-y:\s*auto/.test(classDecls(listTag)))) {
      fail(`The menu list is no longer the flex-growing scroll region: it needs flex: 1, minHeight: 0 AND overflowY: 'auto' together. Found: ${listTag.trim()}\n      minHeight: 0 is the load-bearing one and the easy one to drop — a flex child refuses to shrink below its content without it, so the list grows past the bottom of the nav instead of scrolling inside it, and the menu ends below the bottom edge of the window where nobody can reach it.`);
    } else {
      pass('The menu list is the flex-growing region (flex: 1 + minHeight: 0 + overflowY: auto), so it takes every pixel the header does not.');
    }

    // --- nothing is pinned below it ---------------------------------------
    // This is the "cuts off at the BOTTOM" half. Walk div depth from the list's
    // own opening tag to find where it closes, then look at what is left before
    // </nav>: it must be nothing at all.
    if (listOpen >= 0) {
      let depth = 1, i = listTagEnd + 1, closeAt = -1;
      while (i < navSlice.length && depth > 0) {
        const open = navSlice.indexOf('<div', i), close = navSlice.indexOf('</div>', i);
        if (close < 0) break;
        if (open >= 0 && open < close) { depth++; i = open + 4; }
        else { depth--; i = close + 6; if (depth === 0) closeAt = i; }
      }
      const tail = closeAt < 0 ? '' : navSlice.slice(closeAt).trim();
      if (closeAt < 0) {
        fail('Could not find where the menu list closes inside the sidebar <nav>, so the check that nothing is pinned below it is asserting nothing. Fix the walk rather than leaving it.');
      } else if (/</.test(tail)) {
        fail(`Something is rendered BELOW the menu list inside the sidebar again:\n      ${tail.slice(0, 200)}\n      A pinned block down there is a fixed strip the list can never use, on every screen, all day. The last one was 83 measured pixels holding three links an officer touches about once a month, and it is half of why the menu "cuts off the top and the bottom": the list stopped 83px above the bottom edge of a full-height column. Account controls belong in the user block at the TOP (see AccountMenu) — reachable without scrolling and costing the menu nothing.`);
      } else {
        pass('Nothing is pinned below the menu list, so its scroll region ends at the bottom edge of the window.');
      }
    }

    // --- the header is bounded --------------------------------------------
    // Two things keep it honest: it may never grow (flexShrink: 0 — a header
    // that flexes eats the list instead), and it may not carry a big fixed box.
    // The single largest thing in the 216px header was a 66px avatar disc, and
    // the header's height is the sum of what is stacked inside it, so a cap on
    // any one hard-coded box is the cheapest guard against it creeping back.
    const headOpen = navSlice.indexOf('<header');
    const headSlice = headOpen < 0 ? '' : navSlice.slice(headOpen, listOpen > 0 ? listOpen : undefined);
    const bigBoxes = [...headSlice.matchAll(/\b(?:height|minHeight|width)\s*:\s*(\d{2,})\b/g)]
      .map((m) => Number(m[1])).filter((n) => n > 44);
    if (!headSlice) {
      fail('The sidebar no longer has a <header> above its menu list. The council name, the user block and the menu search all live there, and they have to be OUTSIDE the scroll region or they scroll away with the menu.');
    } else if (!/flexShrink:\s*0/.test(headSlice.slice(0, headSlice.indexOf('>') + 1)) && !hasClass(headSlice.slice(0, headSlice.indexOf('>') + 1), 'lg-shrink-0')) {
      fail('The sidebar header is missing flexShrink: 0. Without it the header and the list negotiate for space and the header — which has a stack of fixed-height content in it — wins, taking the room back off the menu.');
    } else if (bigBoxes.length) {
      fail(`The sidebar header has grown a fixed box of ${bigBoxes.join('px, ')}px again. Everything in that header is stacked, so its height is the sum of those boxes, and the list gets the remainder: at 216px the menu started a fifth of the way down a full-height column on a 768px laptop, which is the "cuts off at the top" half of the complaint. Keep the header to a council line, one user row and the search box — the avatar that started this was 66px.`);
    } else {
      pass('The sidebar header is fixed-size (flexShrink: 0) and carries no oversized box, so the menu starts near the top of the window.');
    }

    // --- Sign out did not go missing --------------------------------------
    // The pinned footer was deleted. Its three controls must still exist, and
    // they must be in the HEADER — above the list, reachable without scrolling
    // a 200-row menu — not somewhere inside the scroll region.
    // They are rendered by <AccountMenu/>, so both halves have to hold: the
    // header has to render it, and it has to still offer all three. Checking
    // only the component would pass with it mounted inside the scroll region;
    // checking only the header would pass with an empty component.
    const acOpen = app.indexOf('function AccountMenu');
    const acSlice = acOpen < 0 ? '' : app.slice(acOpen, app.indexOf('\n}', acOpen));
    const missing = ['Sign out', 'Change password', 'My security'].filter((l) => !acSlice.includes(l));
    if (!/<AccountMenu\b/.test(headSlice)) {
      fail('The sidebar header no longer renders <AccountMenu/>. That is where Change password, My security and Sign out went when the pinned footer was deleted — putting it anywhere else means putting it inside the scrolling list, which turns Sign out into a control an officer has to scroll a 200-row menu to reach. An officer leaving a shared counter PC must be able to sign out without hunting for it.');
    } else if (missing.length) {
      fail(`The sidebar's account menu no longer offers: ${missing.join(', ')}. All three came out of the deleted pinned footer and this menu is now the only place they exist; dropping one does not tidy the menu, it removes the control.`);
    } else {
      pass('Change password, My security and Sign out are all in the account menu in the sidebar header, reachable without scrolling.');
    }

    // --- and it is a real menu, not three buttons in a box ----------------
    // A popup that opens on click owes the user the state and the exits: a
    // trigger that says it opens a menu and whether it is open, a named menu to
    // land in, and Escape to get out (WCAG 4.1.2, 2.1.1, 2.1.2).
    const wants = [
      [/aria-haspopup="menu"/, 'aria-haspopup="menu" on the trigger, so a screen reader announces that the button opens a menu rather than doing something'],
      [/aria-expanded=\{open\}/, 'aria-expanded on the trigger, so its state is announced — a menu button that never says whether it is open is WCAG 4.1.2'],
      [/role="menu"/, 'role="menu" on the popup'],
      [/role="menuitem"/, 'role="menuitem" on each entry'],
      [/e\.key === 'Escape'/, "Escape to close — without it a keyboard user who opens the menu by mistake has no way out but to activate one of its items (WCAG 2.1.2)"],
      [/btnRef\.current\?\.focus\(\)/, 'focus returned to the trigger when the menu closes — otherwise Escape leaves focus on <body> and the user tabs in from the top of the page again'],
    ].filter(([re]) => !re.test(app)).map(([, why]) => why);
    if (missing.length === 0 && wants.length) {
      fail(`The sidebar's account menu is missing: \n      ${wants.join('\n      ')}\n      It is the only way to reach Sign out now, so it is main-navigation furniture and owes the full menu-button contract.`);
    } else if (missing.length === 0) {
      pass('The account menu carries the full menu-button contract: haspopup, expanded state, role="menu"/"menuitem", Escape to close and focus returned to the trigger.');
    }

    // --- the brand still arrives as a token -------------------------------
    // The whole sidebar is painted in the council's colour. A hex typed in here
    // is the supplier's teal baked into the build, on the largest brand-coloured
    // surface in the product, for a council whose colour is navy. (The
    // app-wide reservation of the brand hue is asserted further down this file;
    // this is the sidebar saying it out loud, because it is the one place where
    // getting it wrong is unmissable.)
    const hexes = [...navSlice.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toLowerCase())
      .filter((h) => !['#fff', '#ffffff', '#000', '#000000'].includes(h));
    if (hexes.length) {
      fail(`The sidebar writes a colour as a hex literal: ${[...new Set(hexes)].join(', ')}. The menu is the biggest brand-coloured surface in the staff app and a council receives a PREBUILT zip with no toolchain — a literal here is the supplier's colour, permanently, on the first thing they see. Use PURPLE/BRAND from ui.ts (they resolve through var(--lg-brand) at paint time) or an rgba(255,255,255,…) overlay for the tints on top of it.`);
    } else {
      pass('Every colour in the sidebar is the brand token or a white overlay on it — a council’s own colour reaches the menu without a rebuild.');
    }
  }
}

// ---------------------------------------------------------------------------
// The migration wizard — upload the file, don't post the rows
// ---------------------------------------------------------------------------
// A council's cutover goes through apps/web/src/MigrationWizard.tsx, and the two
// things that made the old one unusable are both invisible in a diff.
//
// It PARSED THE CSV IN THE BROWSER AND POSTED EVERY ROW AS ONE REQUEST BODY.
// That is fine for the template file somebody tests with and fine for nothing
// else: the body limit is 30 MB and 100,000 properties is 30–60 MB, so a real
// property register failed outright, and under the limit it froze the tab for
// fifteen to twenty-five minutes inside a single HTTP request against a
// thirty-second query timeout. The batch path — open a batch, post the raw file
// in slices, start it, poll — removes the size limit, the timeout, the frozen
// tab and the un-resumable load together. Reaching for `migLoad` again because
// it is one line instead of four would quietly put all four back.
//
// It also has to decide WHEN A LOAD HAS STOPPED, and `partially_completed` —
// every row decided, at least one failed — is a terminal status. On a real
// council extract it is the NORMAL outcome; the good rows are in. Code that
// waits for `completed` alone waits forever on a load that finished ten minutes
// ago, and to the operator that is indistinguishable from a hang. The API sends
// `finished` and the whole vocabulary in `terminalStatuses` on every progress
// response precisely so no client has to keep a copy that can go stale.
//
// Neither of those shows up on screen until it is somebody's cutover day, so
// both are asserted here.
console.log('\n  Migration wizard');
{
  const WEB_SRC = path.join(ROOT, 'apps/web/src');
  // Comments out first, as in the sections above: this file's own explanations
  // quote the very patterns the checks hunt for, and so does the wizard's. The
  // stripper is the one shared lexer, db/stripcomments.js.
  const strip = code;
  const wizard = strip(read(path.join(WEB_SRC, 'MigrationWizard.tsx')));

  // --- 1. The file is uploaded, not posted as rows -------------------------
  const uploads = ['migCreateBatch', 'migUploadChunk', 'migStartBatch', 'migBatch(']
    .filter((fn) => !wizard.includes(fn));
  // `migLoad` and `importRecords` are the row-at-a-time doors. They still exist
  // for the small screens that legitimately use them; the wizard must not.
  const rowPosts = ['migLoad(', 'importRecords(']
    .filter((fn) => wizard.includes(fn));
  if (uploads.length) {
    fail(`The migration wizard no longer uploads the file through the batch path — it is missing ${uploads.join(', ')}. A cutover file is opened as a batch (migCreateBatch), sent in slices (migUploadChunk), started (migStartBatch) and then polled (migBatch). Without that the browser is holding one request open for the whole load again: 100,000 properties is 30–60 MB against a 30 MB body limit, and even under it the tab freezes for fifteen to twenty-five minutes against a thirty-second query timeout.`);
  } else if (rowPosts.length) {
    fail(`The migration wizard posts parsed rows in one request body again (${rowPosts.join(', ')}). That is the failure this screen was rewritten to remove: the whole file in one body fails outright above the 30 MB limit, freezes the tab for fifteen to twenty-five minutes under it, cannot be resumed, cannot be reverted and cannot report progress. Upload the raw file in slices and poll the batch instead — api.migCreateBatch / migUploadChunk / migStartBatch / migBatch.`);
  } else {
    pass('The migration wizard uploads the raw file in slices and polls the batch, so no request is held open for the duration of a load.');
  }

  // --- 2. Terminality comes from the server, not from a copy of the list ----
  // A literal terminal list is the specific regression: it is always written as
  // "completed", it is always missing `partially_completed`, and the symptom is
  // a finished load that spins for ever.
  const readsVocabulary = /terminalStatuses/.test(wizard);
  const hardCoded = [
    [/status\s*===\s*['"]completed['"]/, "status === 'completed'"],
    [/\[[^\]]*['"]completed['"][^\]]*\]/, "a literal array of statuses"],
    [/['"]partially_completed['"]/, "the string 'partially_completed'"],
  ].filter(([re]) => re.test(wizard)).map(([, what]) => what);
  if (hardCoded.length) {
    fail(`The migration wizard decides whether a load has finished from a status list of its own (${hardCoded.join('; ')}). Every copy of that list goes stale, and the copy that matters is always the one that forgot \`partially_completed\` — the status of a file that loaded with one bad row in it, which is the normal outcome of a real council extract. The load finishes, the screen polls for ever, and the operator is looking at what appears to be a hang. Read \`finished\` / \`terminalStatuses\` off the progress response (batchFinished() in MigrationWizard.tsx) — the API sends them on every poll so that no client has to hold a copy.`);
  } else if (!readsVocabulary) {
    fail('The migration wizard no longer reads `terminalStatuses` from the progress response. That is the API\'s own list of the statuses that mean "this load is not going to change again", sent on every poll so a client never has to keep one. Without it the screen is guessing when a load has stopped.');
  } else {
    pass('The migration wizard takes the terminal statuses from the server on every poll, so `partially_completed` cannot be mistaken for a load that is still running.');
  }

  // --- 3. One browser CSV parser ------------------------------------------
  // There were three, in three screens, already drifting apart — one accepted
  // tabs, none of them stripped a BOM. The migration wizard is not allowed one
  // at all now (the server parses the file it uploads); the two screens that
  // still POST rows share apps/web/src/csv.ts.
  const parserIn = (src) => /function\s+parseCsv\s*\(/.test(src) || /const\s+parseCsv\s*=\s*(?:\(|function)/.test(src);
  const rolled = fs.readdirSync(WEB_SRC)
    .filter((f) => /\.tsx?$/.test(f) && f !== 'csv.ts')
    .filter((f) => parserIn(strip(read(path.join(WEB_SRC, f)))));
  if (!fs.existsSync(path.join(WEB_SRC, 'csv.ts')) || !/export function parseCsv/.test(read(path.join(WEB_SRC, 'csv.ts')))) {
    fail('apps/web/src/csv.ts no longer exports parseCsv. It is the one browser-side CSV parser; without it the screens that still post rows go back to carrying a copy each, and a copy is what let one of them break on a line break inside a quoted field — an owner name typed over two lines — while the others did not.');
  } else if (parserIn(wizard)) {
    fail('The migration wizard has its own CSV parser again. It should not have one at all: the file is uploaded raw and the SERVER parses it, which is the only way the parse can be the same one the load uses. The browser\'s only job with the bytes is to slice them for the upload and take a leading sample for /api/migration/analyse.');
  } else if (rolled.length) {
    fail(`These screens declare a CSV parser of their own instead of using apps/web/src/csv.ts:\n      ${rolled.join('\n      ')}\n      There were three copies of it before, and they had already drifted — one accepted tab-separated pastes, none of them stripped the UTF-8 BOM that Excel's "CSV UTF-8" writes, and a BOM turns the first column heading into something no mapping matches. Import parseCsv from './csv'.`);
  } else {
    pass('One browser-side CSV parser, in csv.ts, and the migration wizard has none — the server parses the file it uploads.');
  }
}

// ---------------------------------------------------------------------------
// Accessibility (WCAG 2.2 Level AA)
// ---------------------------------------------------------------------------
// LGERP is sold to NSW councils, and a council buys against an accessibility
// obligation: they will ask for a conformance report and they will be held to
// it. A September 2026 audit drove both applications with axe-core and a
// keyboard and found 2,562 failing nodes across the 273 staff screens and 60
// across the resident app — including whole classes of defect that no amount of
// reading the code had caught.
//
// Every check below guards a fix that was made for that audit, and every one of
// them guards something that is INVISIBLE on screen. Nothing here changes how
// the product looks, so nothing here will be noticed if it regresses — which is
// exactly why it is asserted rather than remembered. See ACCESSIBILITY.md for
// the findings, the method and what is still outstanding.
console.log('\n  Accessibility (WCAG 2.2 AA)');
{
  const WEB = path.join(ROOT, 'apps/web');
  const WEB_SRC = path.join(WEB, 'src');
  const MOBILE_SRC = path.join(ROOT, 'apps/mobile/src');
  const webFiles = fs.readdirSync(WEB_SRC).filter((f) => /\.tsx?$/.test(f));
  const mobileScreens = fs.readdirSync(path.join(MOBILE_SRC, 'screens')).filter((f) => /\.tsx$/.test(f));

  // --- Every screen has a heading (WCAG 1.3.1, Level A) ---------------------
  // Before the audit there was not ONE <h1>–<h6> anywhere in the staff app.
  // Visually it is full of headings; in the accessibility tree it was a flat run
  // of text, so a screen-reader user had no outline and no way to jump to the
  // content of any of the 273 screens. ScreenTitleBar is the shared header they
  // all render, so the heading lives there — one change, every screen.
  const chrome = read(path.join(WEB_SRC, 'ScreenChrome.tsx'));
  if (!/<h1[\s>]/.test(chrome)) {
    fail('ScreenTitleBar no longer renders its title as an <h1>. Every staff screen loses its only heading, and with it any way for a screen-reader user to find the content (WCAG 1.3.1).');
  } else {
    pass('Every staff screen’s title is a real <h1>, so the page has an outline a screen reader can navigate.');
  }
  const appHeader = read(path.join(MOBILE_SRC, 'components/AppHeader.tsx'));
  if (!/accessibilityRole="header"/.test(appHeader)) {
    fail('The resident app’s screen title is no longer marked as a heading, so the app has no outline on any screen (WCAG 1.3.1).');
  } else {
    pass('The resident app’s screen title is announced as a heading.');
  }

  // --- The page title describes the screen (WCAG 2.4.2, Level A) ------------
  // Both apps are single-page apps. The staff tab said "LGERP — Property" on
  // every screen including Payroll; the resident tab said the ROUTE name,
  // "SignIn" / "NewVenueBooking". The title is the first thing a screen reader
  // reads after a navigation, so being wrong is worse than being vague.
  const a11y = read(path.join(WEB_SRC, 'a11y.ts'));
  const mainTsx = read(path.join(WEB_SRC, 'main.tsx'));
  // The call now takes an argument — the COUNCIL's name, from branding.tsx —
  // because a staff member scanning a tab strip for their system is not looking
  // for the word the supplier uses. It falls back to the product name, so the
  // guarantee this check exists for is unchanged: <title> follows the screen.
  if (!/startTitleSync/.test(a11y) || !/startTitleSync\(/.test(mainTsx)) {
    fail('The staff app no longer keeps <title> in step with the screen on show, so every screen reports itself as the one the app happened to boot on (WCAG 2.4.2).');
  } else {
    pass('The staff browser tab names the screen you are actually on.');
  }
  if (!/doc\.title\s*=/.test(appHeader)) {
    fail('The resident app no longer sets a readable document title, so the tab and the screen-reader announcement fall back to the route identifier (WCAG 2.4.2).');
  } else {
    pass('The resident app names each screen in the browser tab.');
  }

  // --- Controls are named (WCAG 4.1.2 / 3.3.2, Level A) ---------------------
  // The staff app writes labels as SIBLINGS of their inputs, ~1,200 times, with
  // no htmlFor. a11y.ts pairs them at runtime. The audit found a further 175
  // controls with no label element at all — grid-cell filters named only by the
  // column header above them, and search boxes named only by a placeholder —
  // so the second pass derives a name from text the sighted user is already
  // reading. Both passes have to run, and they have to keep running as the app
  // re-renders, or most forms in the product go back to "edit, blank".
  if (!/startLabelAssociation/.test(mainTsx)) {
    fail('main.tsx no longer starts the label association, so ~1,200 staff fields report as unlabelled (WCAG 3.3.2 / 4.1.2).');
  } else if (!/nameFromColumnHeader/.test(a11y) || !/nameControls/.test(a11y)) {
    fail('a11y.ts no longer derives a name for controls that have no label element — the register filter rows and editable grid cells go back to being anonymous edit boxes (WCAG 4.1.2).');
  } else if (!/MutationObserver/.test(a11y)) {
    fail('a11y.ts no longer re-runs on DOM changes, so anything rendered after the first paint — every drawer, every opened screen — is unlabelled again (WCAG 4.1.2).');
  } else {
    pass('Staff form controls are named, including grid-cell filters, and the naming re-runs as the app re-renders.');
  }
  // The resident app's shared field is the other half of the same story.
  const ui = read(path.join(MOBILE_SRC, 'components/ui.tsx'));
  // `aria-describedby` now points at a computed id — the field's own error line
  // when it has one, or a screen-level banner the caller has named (sign-in has
  // no per-field wording to show, because saying WHICH of the two was wrong
  // tells an attacker whether an address is registered). The check follows.
  if (!/accessibilityLabel=\{label/.test(ui) || !/aria-describedby=\{describe\}/.test(ui) || !/aria-invalid/.test(ui)) {
    fail('The resident Field no longer names its input, or no longer ties its error message to it — the field announces as "edit, blank" and the error is red text related to nothing (WCAG 4.1.2, 3.3.1).');
  } else {
    pass('Every resident field names its input and points at its own error message.');
  }

  // --- Interactive things declare that they are (WCAG 4.1.2, Level A) ------
  // React Native Web renders <Pressable> as a focusable <div> and emits
  // role="button" ONLY when the component asks for it. 86 of the resident app's
  // 97 Pressables did not, including the Home tiles and — until the shared
  // Button was fixed — "Sign in". They were reachable and operable, so nothing
  // looked broken; they were simply announced as loose text.
  // Finding the end of a JSX tag needs a real scan, not a regex: `onPress={() =>
  // go()}` and a comment mentioning <div> both contain a ">" that is not the end
  // of the tag, and a regex that stops at the first one reports controls as
  // unlabelled that are perfectly fine.
  function jsxTagEnd(text, start) {
    let i = start, depth = 0, quote = null;
    while (i < text.length) {
      const c = text[i];
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = null; }
      // A `//` comment inside a tag runs to the end of the line and can contain
      // anything, including a ">".
      else if (c === '/' && text[i + 1] === '/') { const nl = text.indexOf('\n', i); if (nl < 0) return -1; i = nl; }
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) return i;
      i++;
    }
    return -1;
  }
  let bareControls = [];
  const componentFiles = ['ui.tsx', 'inputs.tsx', 'Calendar.tsx', 'AppHeader.tsx']
    .map((f) => path.join(MOBILE_SRC, 'components', f));
  const screenFiles = mobileScreens.map((f) => path.join(MOBILE_SRC, 'screens', f));
  for (const file of screenFiles.concat(componentFiles)) {
    const src = read(file);
    for (let i = src.indexOf('<Pressable'); i >= 0; i = src.indexOf('<Pressable', i + 1)) {
      const end = jsxTagEnd(src, i);
      if (end < 0) continue;
      const tag = src.slice(i, end);
      // Either spelling counts: `accessibilityRole` is React Native's, `role`
      // is the newer web-style prop React Native Web also accepts (the drawer
      // panel uses role="dialog", which is not a button and must not become one).
      if (!/onPress/.test(tag) || /accessibilityRole|(?<![A-Za-z])role=/.test(tag)) continue;
      // A Pressable can legitimately have no role — the modal scrim is a
      // tap-anywhere-to-close convenience that duplicates Escape, and calling it
      // a button both announces a control that is not one and nests the whole
      // dialog inside a button. Such a case says so in place, where the next
      // reader is looking, rather than in a list kept somewhere else.
      if (/a11y-ok:/.test(tag)) continue;
      bareControls.push(path.basename(file));
    }
  }
  bareControls = [...new Set(bareControls)];
  if (bareControls.length) {
    fail(`These resident screens have a Pressable with an onPress and no accessibilityRole, so it reaches the browser as an anonymous focusable <div>: ${bareControls.join(', ')} (WCAG 4.1.2). Add accessibilityRole, or say why not with an "a11y-ok:" comment inside the tag.`);
  } else {
    pass('Every tappable thing in the resident app declares itself a button.');
  }
  // The staff row-action menu is the same defect in the other app: the ⋯ button
  // opened, and every item inside it was a <div onClick> a keyboard could not
  // reach. That menu is the primary route into the action screens on every
  // register in the product.
  const rowCog = read(path.join(WEB_SRC, 'RowCog.tsx'));
  if (!/role="menuitem"/.test(rowCog) || !/<button/.test(rowCog)) {
    fail('RowCog’s menu items are no longer buttons. The ⋯ menu opens for a keyboard user and then offers nothing they can choose — the main route into the action screens on every register (WCAG 2.1.1, Level A).');
  } else if (!/ArrowDown/.test(rowCog) || !/Escape/.test(rowCog)) {
    fail('RowCog no longer implements the menu keyboard contract (arrows to move, Escape to leave). A menu you can enter and not leave is a keyboard trap (WCAG 2.1.2).');
  } else {
    pass('The row-action menu on every register can be opened, walked and dismissed from the keyboard.');
  }
  // The breadcrumb is often the shortest way out of a screen three menu levels
  // deep, and it was <span onClick>.
  if (!/className="lg-crumb[ "]/.test(chrome) || !/<button type="button" className="lg-crumb[ "]/.test(chrome)) {
    fail('Breadcrumb segments are no longer buttons, so the quickest way back out of a deep screen is mouse-only (WCAG 2.1.1).');
  } else if (!/aria-current="page"/.test(chrome)) {
    fail('The breadcrumb no longer marks the current screen with aria-current, so the segment you are already on is announced as somewhere to go.');
  } else {
    pass('Breadcrumb segments are keyboard-reachable, and the current one says so.');
  }

  // --- Dialogs are modal to assistive technology too (WCAG 4.1.2 / 2.1.2) --
  // The focus trap only stops the TAB KEY. A screen-reader user browsing with
  // the virtual cursor could arrow straight out of an open drawer into the 339
  // controls still sitting behind it, with nothing to say they had left.
  const dialog = read(path.join(WEB_SRC, 'Dialog.tsx'));
  if (!/setAttribute\('inert'/.test(dialog) || !/aria-hidden/.test(dialog)) {
    fail('useDialog no longer makes the page behind a drawer inert, so a screen-reader user can wander out of an open dialog into the screen it is covering (WCAG 4.1.2).');
  } else if (!/restoreTo\?\.focus/.test(dialog) || !/Escape/.test(dialog)) {
    fail('useDialog no longer restores focus to the opener, or no longer closes on Escape — a keyboard user is left stranded when the drawer closes (WCAG 2.1.2, 2.4.3).');
  } else {
    pass('An open drawer traps Tab, hides the page behind it from assistive technology, closes on Escape and gives focus back.');
  }
  // --- The records and disposal screens ask in the PRODUCT'S dialog --------
  //
  // Every consequential action on those screens went through `window.confirm`,
  // and releasing a hold went through `window.prompt`. Three things were wrong
  // with that, and only on those screens does the third one destroy anything:
  //
  //   · it is not the product — a grey browser strip, in the browser's font,
  //     with "OK" on the button, is where a records manager authorised a
  //     destruction;
  //   · a native confirm is announced as one undifferentiated run of speech,
  //     with no heading, no description and a button whose name ("OK") says
  //     nothing about what is about to happen — while `useDialog` above already
  //     solves every part of that for the rest of the product;
  //   · `window.prompt` cannot REQUIRE anything, so a legal hold could be
  //     released with an empty reason, and " " passed the `if (!reason)` guard
  //     the screen had.
  //
  // The three checks below are, in order: the browser dialogs are gone; the
  // consequence sentences that were written into them SURVIVED the move (a
  // dialog that replaced them with "Are you sure?" would be worse than the
  // confirm it replaced); and the reason is still required.
  const RECORDS_SCREENS = [
    'DisposalRuns.tsx', 'DisposalAuthorities.tsx', 'RecordsMapping.tsx',
    'RecordsClassification.tsx', 'RecordSentence.tsx', 'AuthorityLoad.tsx',
  ];
  const browserDialogs = [];
  for (const f of RECORDS_SCREENS) {
    // Comments explaining what was replaced are the point of the change, so
    // only CODE counts, through the one shared stripper (db/stripcomments.js).
    // The copy that used to sit here took out only comments that START a line, so
    // a `confirm(` quoted in a trailing comment after real code would have failed
    // a screen that is correct.
    if (/(?:^|[^.\w])(?:window\.)?(?:confirm|prompt)\s*\(/m.test(code(read(path.join(WEB_SRC, f))))) browserDialogs.push(f);
  }
  if (browserDialogs.length) {
    fail(`These records screens still ask through the browser's own confirm/prompt: ${browserDialogs.join(', ')}. They are unstyled, they are announced to a screen reader as one undifferentiated block with an "OK" button, and a prompt cannot require an answer — use the product's ConfirmDialog (apps/web/src/Dialog.tsx).`);
  } else {
    pass('Every consequential action on the records and disposal screens asks in the product’s own dialog, not the browser’s.');
  }

  // THE CONSEQUENCE SENTENCES, ONE AT A TIME. Each was written deliberately and
  // says what the action DOES rather than what the button is called. They are
  // asserted by phrase, in the file that must carry them, so a rewrite that
  // shortens one to "Are you sure?" fails here rather than in a support call
  // after a council has retired a class and wondered why nothing can be
  // disposed of.
  const CONSEQUENCES = [
    ['DisposalRuns.tsx', 'No record in any register can be destroyed while it is in force',
      'placing a hold over EVERYTHING'],
    ['DisposalRuns.tsx', 'a narrower hold is easier to', 'the advice to hold less than everything'],
    ['DisposalRuns.tsx', 'They become destroyable from that date like any other record',
      'releasing a file safety rule 1 is holding'],
    ['DisposalRuns.tsx', 'Records it has already decided keep the class it gave them',
      'switching a rule off'],
    ['DisposalRuns.tsx', 'it has never decided anything, so nothing loses its explanation',
      'removing a rule outright'],
    ['DisposalRuns.tsx', 'will be permanently destroyed. This cannot be undone',
      'executing a disposal run'],
    ['DisposalAuthorities.tsx', 'will stop pointing at anything', 'deleting an authority'],
    ['DisposalAuthorities.tsx', 'Records already sentenced under it are protected',
      'what stops an authority deletion'],
    ['DisposalAuthorities.tsx', 'Class switched off', 'retiring a class'],
    ['RecordSentence.tsx', 'the note explaining why it was filed here is removed with it',
      'removing a per-document override'],
    ['RecordsMapping.tsx', 'fall back to the', 'removing a records mapping'],
  ];
  const lostSentences = [];
  for (const [file, phrase, what] of CONSEQUENCES) {
    if (!read(path.join(WEB_SRC, file)).includes(phrase)) lostSentences.push(`${what} (${file})`);
  }
  if (lostSentences.length) {
    fail(`These consequence sentences have been lost from the records screens: ${lostSentences.join('; ')}. Each one says what the action actually does — "Class switched off" is why a retired class stops every record under it being disposed of — and a dialog without them is worse than the confirm it replaced.`);
  } else {
    pass('Every consequence sentence written into the old browser prompts survives in the product’s dialog.');
  }

  // THE DIALOG ITSELF: modal semantics, the description read out with it, and a
  // reason that is genuinely required.
  if (!/role="alertdialog"/.test(dialog) || !/aria-describedby/.test(dialog)) {
    fail('ConfirmDialog is no longer an alertdialog with its consequence as the description, so a screen reader announces the title and leaves the sentence saying what will happen for the user to go and find (WCAG 4.1.2).');
  } else if (!/useDialog\(onCancel\)/.test(dialog)) {
    fail('ConfirmDialog no longer goes through useDialog, so it has no focus trap, no Escape and no focus restoration — the three things the browser confirm at least did for itself.');
  } else if (!/consequence: ReactNode/.test(dialog)) {
    fail('ConfirmDialog’s consequence is no longer a required prop. It is the sentence saying what the action does, and making it optional is how it goes missing.');
  } else {
    pass('The records dialog is a real alertdialog: its consequence is the description, it traps focus and Escape closes it.');
  }
  /* Two guards, named by what they DO rather than by the local variable that
     holds the answer. The first version of this check spelled out
     `needsReason && !given`, so renaming that variable failed the build while
     the behaviour was untouched - and a check that fails on a rename is a check
     somebody eventually deletes. What has to be true is that an empty required
     reason produces a refusal sentence AND cannot be submitted. */
  const refuses = /if \(\s*\w+ && !given\s*\)/.test(dialog);
  const cannotSubmit = /disabled=\{[^}]*!given/.test(dialog);
  if (!/A reason is required/.test(dialog) || !refuses || !cannotSubmit) {
    fail('ConfirmDialog no longer requires the typed reason it asked for. Releasing a legal hold asks why, the answer is written onto the release, and this is the check that stops it being empty — which is exactly what window.prompt could not do.');
  } else if (!/reason: \{\s*$|reason: \{/m.test(read(path.join(WEB_SRC, 'DisposalRuns.tsx')))) {
    fail('Releasing a hold no longer asks for a reason at all. It is what the council answers an audit with when asked why records stopped being protected.');
  } else {
    pass('Releasing a hold still requires a written reason, and an empty or whitespace-only one is refused.');
  }

  // The resident drawer is the same idea in the other app, and it also had no
  // Escape at all on the web build residents actually use.
  if (!/role="dialog"/.test(appHeader) || !/aria-modal/.test(appHeader)) {
    fail('The resident navigation drawer is no longer a modal dialog, so the screen behind it stays in the accessibility tree while it is open (WCAG 4.1.2).');
  } else if (!/e\.key === 'Escape'/.test(appHeader)) {
    fail('The resident drawer no longer closes on Escape. React Native’s onRequestClose is the Android back button only, so on the web PWA a keyboard user who opens the menu is stuck in it (WCAG 2.1.2).');
  } else {
    pass('The resident navigation drawer is a real modal dialog and Escape closes it.');
  }

  // --- Errors and status messages are announced (WCAG 4.1.3, AA) -----------
  // S.err is a STYLE OBJECT used at 265 call sites; a style cannot carry a role,
  // so the role is on the element. Every "Incorrect username or password" and
  // every "Saved" in the staff app was silent before this.
  //
  // TWO SHAPES COUNT, and the second is the better one. The role can sit on the
  // banner itself, which is the 265-call-site pattern; or the banner can be
  // rendered INSIDE a live region that is already in the DOM, which is what the
  // sign-in and EDRMS drop-folder screens now do. The second is stronger for
  // the same reason it looks like more work: a region that mounts at the same
  // moment as its first message is not announced at all, because assistive
  // technology has to have been watching the node BEFORE its contents changed.
  // So a banner wrapped in a region that was already there is announced; one
  // that arrives carrying its own role="alert" is announced by most screen
  // readers and missed by some. Neither may be a bare red box.
  //
  /** Is this banner inside a live region whose opening tag is just above it? */
  const insideLiveRegion = (src, at) => {
    const open = src.lastIndexOf('<', at);
    if (open < 0) return false;
    const window = src.slice(Math.max(0, open - 400), open);
    const k = Math.max(
      window.lastIndexOf('role="alert"'), window.lastIndexOf('role="status"'), window.lastIndexOf('aria-live='),
    );
    // Nothing may have CLOSED between that region's opening tag and this
    // banner, or the banner is a sibling of the region rather than inside it.
    return k >= 0 && !window.slice(k).includes('</');
  };
  let unannounced = [];
  for (const f of webFiles) {
    const src = fs.readFileSync(path.join(WEB_SRC, f), 'utf8');
    // Since styling S4 the banner is the lg-err class rather than S.err.
    const patterns = [/style=\{\{?\s*\.\.\.S\.err\b[\s\S]{0,160}?\}\}?/g, /style=\{S\.err\}/g, /className="lg-err(?:\s[^"]*)?"/g];
    for (const re of patterns) {
      let flagged = false;
      for (const m of src.matchAll(re)) {
        const after = src.slice(m.index + m[0].length, m.index + m[0].length + 40);
        if (/^\s*(?:\w[\w-]*=(?:"[^"]*"|\{\{[^}]*\}\}|\{[^}]*\})\s*)*(role|aria-live)=/.test(after)) continue;
        const tagStart = src.lastIndexOf('<', m.index);
        if (tagStart >= 0 && /\b(role="(alert|status)"|aria-live=)/.test(src.slice(tagStart, m.index))) continue;
        if (insideLiveRegion(src, m.index)) continue;
        unannounced.push(f); flagged = true; break;
      }
      if (flagged) break;
    }
  }
  unannounced = [...new Set(unannounced)];
  if (unannounced.length) {
    fail(`These files show an error banner that nothing announces — it appears without focus moving to it, so a screen-reader user is never told: ${unannounced.slice(0, 6).join(', ')}${unannounced.length > 6 ? ` and ${unannounced.length - 6} more` : ''} (WCAG 4.1.3). Either put role="alert" next to style={S.err}, or render the banner inside a live region that is already mounted, which is better still.`);
  } else {
    pass('Every error banner in the staff app is a live region, so a failure is spoken and not merely coloured.');
  }
  if (!/accessibilityLiveRegion/.test(ui) || !/accessibilityRole=\{kind === 'error' \? 'alert'/.test(ui)) {
    fail('The resident Banner is no longer a live region. It is how every error and every confirmation in that app is shown, and without this none of them are announced (WCAG 4.1.3).');
  } else {
    pass('Resident banners announce themselves: errors assertively, confirmations politely.');
  }

  // --- Signing in without a memory test (WCAG 2.2, 3.3.8, AA) --------------
  // 3.3.8 is new in WCAG 2.2 and is the one most likely to be missed after SSO
  // and TOTP land. `autocomplete` is the mechanism that lets a password manager
  // fill — or generate and store — the secret; without it the user is thrown
  // back on remembering and retyping it, which is the cognitive function test
  // the criterion exists to remove. Nothing here may block paste either.
  const login = read(path.join(WEB_SRC, 'Login.tsx'));
  const pwFields = (login.match(/type="password"/g) || []).length;
  const pwAuto = (login.match(/autoComplete="(current|new)-password"/g) || []).length;
  if (pwAuto < pwFields) {
    fail(`Login.tsx has ${pwFields} password fields but only ${pwAuto} declare autocomplete. A password manager cannot fill or generate the rest, so signing in becomes a memory test (WCAG 2.2, 3.3.8).`);
  } else if (!/autoComplete="one-time-code"/.test(login)) {
    fail('The two-step code field no longer declares autocomplete="one-time-code", so a phone cannot offer the code it has just received (WCAG 3.3.8).');
  } else if (/onPaste=\{[^}]*preventDefault/.test(login)) {
    fail('Something on the sign-in screen blocks paste. A second factor that cannot be pasted into is a cognitive function test (WCAG 3.3.8).');
  } else {
    pass('Staff sign-in, two-step verification and password changes all work with a password manager, and paste is never blocked.');
  }
  const signIn = read(path.join(MOBILE_SRC, 'screens/SignInScreen.tsx'));
  const changePw = read(path.join(MOBILE_SRC, 'screens/ChangePasswordScreen.tsx'));
  if (!/autoComplete="current-password"/.test(signIn) || !/autoComplete="new-password"/.test(changePw)) {
    fail('The resident sign-in or change-password fields no longer declare autocomplete, so a resident’s password manager cannot help them (WCAG 3.3.8).');
  } else {
    pass('Resident sign-in and password changes work with a password manager.');
  }

  // --- Colour that can actually be read (WCAG 1.4.3, AA) -------------------
  // The design tokens were fixed once before; what the earlier pass missed was
  // ~1,000 places that never used the tokens and wrote their own grey inline.
  // These specific values measured 1.9–4.5:1 as small text and every one of them
  // needed 4.5. They are listed by value because that is how they come back:
  // somebody types #888 because it looks about right.
  const BANNED = ['#888', '#999', '#aaa', '#777', '#bbb', '#9ca3af', '#9aa0a8', '#6b7280', '#8a909a', '#98a0a8'];
  const offenders = [];
  for (const f of webFiles) {
    const src = fs.readFileSync(path.join(WEB_SRC, f), 'utf8');
    for (const g of BANNED) {
      // Only as a TEXT colour. The same values are legitimate as borders and
      // fills, and the row rules inside a register stay deliberately light —
      // a row rule is decoration, not a control boundary.
      const re = new RegExp(`(?<![A-Za-z])color:\\s*['"]${g}['"]`, 'g');
      if (re.test(src)) { offenders.push(`${f} (${g})`); break; }
    }
  }
  if (offenders.length) {
    fail(`These files set body text in a grey below 4.5:1: ${offenders.slice(0, 6).join(', ')}${offenders.length > 6 ? ` and ${offenders.length - 6} more` : ''}. Use MUT from ui.ts (WCAG 1.4.3).`);
  } else {
    pass('No staff screen sets its text in a grey that cannot reach 4.5:1.');
  }
  // A status chip draws itself as `colour at 13% behind the same colour at full
  // strength`, and many of those colours are configured by the COUNCIL, not by
  // us. Fixing the seed data would fix the demonstration and leave every real
  // council free to configure something unreadable on day one.
  const uiTs = read(path.join(WEB_SRC, 'ui.ts'));
  if (!/export function chipColors/.test(uiTs)) {
    fail('ui.ts no longer exports chipColors(). Status-chip colours come from the council’s own configuration, and without this a council can configure a chip nobody can read (WCAG 1.4.3).');
  } else {
    pass('Status chips guarantee their own contrast whatever colour a council configures, keeping the hue they chose.');
  }

  // --- Target size, reflow and focus visibility (WCAG 2.5.8, 1.4.10, 2.4.11)
  // All three live in one stylesheet, and all three are invisible when they
  // break: nothing looks wrong about a 13-pixel target or a page that only
  // scrolls sideways at 320px.
  const indexHtml = read(path.join(WEB, 'index.html'));
  if (!/focus-visible/.test(indexHtml) || !/outline: 3px solid/.test(indexHtml)) {
    fail('The global :focus-visible ring is gone. Several controls set outline:none with nothing in its place, so tabbing through the app moves focus invisibly (WCAG 2.4.7).');
  } else if (!/2\.5\.8/.test(indexHtml) || !/min-height: 24px/.test(indexHtml)) {
    fail('The 24px minimum target rules are gone. 810 controls across 244 screens were under the minimum before them, mostly column-sort buttons and menu chevrons (WCAG 2.2, 2.5.8).');
  } else if (!/scroll-margin-top/.test(indexHtml)) {
    fail('The scroll margins are gone. The left menu’s sticky header is 181px tall and completely covers a row the browser has just scrolled focus to (WCAG 2.2, 2.4.11).');
  } else if (!/max-width: (900px|959\.98px)/.test(indexHtml) || !/\.lg-gridwrap \{ max-width: 100%/.test(indexHtml)) {
    fail('The narrow-viewport rules are gone, so at 320 CSS pixels a register scrolls the whole PAGE sideways instead of scrolling the table inside its own box (WCAG 1.4.10).');
  } else {
    pass('Focus is always visible, targets meet the 24px minimum, and a register reflows to 320px without the page scrolling sideways.');
  }
  const appTsxWeb = read(path.join(WEB_SRC, 'App.tsx'));
  if (!/className="lg-skip"/.test(appTsxWeb) || !/<main id="lg-main"/.test(appTsxWeb) || !/className=(?:"lg-shell"|\{`lg-shell)/.test(appTsxWeb)) {
    fail('The app shell has lost its skip link, its <main> landmark or the lg-shell hook the reflow rules need — a keyboard user is back to arrowing past a 200-item menu on every screen (WCAG 2.4.1, 1.3.1, 1.4.10).');
  } else {
    pass('The staff shell keeps its skip link, its landmarks and its reflow hook.');
  }

  // --- State a screen reader can read (WCAG 4.1.2) -------------------------
  // React Native Web 0.19 does NOT translate accessibilityState.checked into
  // aria-checked, so 13 notification switches announced as switches with no
  // on/off state at all — a resident could not tell what they were subscribed to.
  const notif = read(path.join(MOBILE_SRC, 'screens/NotificationSettingsScreen.tsx'));
  if (/accessibilityRole="switch"/.test(notif) && !/aria-checked=/.test(notif)) {
    fail('The notification topic chips declare role="switch" but no aria-checked. React Native Web does not derive it from accessibilityState, so the switches announce with no on/off state (WCAG 4.1.2).');
  } else {
    pass('Notification switches announce whether they are on.');
  }

  /* =========================================================================
   * A ROLE IS NOT A NAME, AND NEITHER IS A STATE
   * =========================================================================
   * Everything above this point asks whether a control declares a ROLE. That is
   * what the first pass fixed and it is what this suite grew up checking, and
   * it let an entire class of defect through underneath it: 97 Pressables all
   * saying role="button", 43 text boxes saying "edit, blank", and not one of
   * them saying WHAT it was or WHETHER IT WAS ON. A conformance report written
   * off a role scan reads as a pass.
   *
   * All four checks below rest on one fact about the build councils actually
   * run. React Native Web 0.19's createDOMProps handles `aria-*` props and
   * Pressable's own `disabled` prop, and IGNORES `accessibilityState`
   * completely: it is not in the prop list the module destructures, so
   * `accessibilityState={{ checked, disabled, busy, selected }}` reaches the
   * browser as nothing at all. Every control in this app that communicated its
   * state that way communicated it only to the native builds, which no council
   * runs. The notification chips found this once (see above) and wrote
   * aria-checked out by hand with a comment saying why; these checks are that
   * discovery applied to the rest of the app, and kept.
   *
   * The three scans share the source-stripping and tag-walking helpers defined
   * earlier in this block, because this file and the app both discuss these
   * defects in prose that quotes the very attributes being looked for, and a
   * scan that reads comments reports the explanation as the bug.
   * ===================================================================== */
  {
    // Comments come out with the LINE COUNT KEPT, so a failure can name a line a
    // person can go to. That is the whole reason the shared stripper has two
    // variants; there is no second implementation behind it.
    const stripSource = codeKeepingLines;
    const lineAt = (src, i) => src.slice(0, i).split('\n').length;
    const residentFiles = [
      ...mobileScreens.map((f) => path.join(MOBILE_SRC, 'screens', f)),
      ...fs.readdirSync(path.join(MOBILE_SRC, 'components')).filter((f) => /\.tsx$/.test(f))
        .map((f) => path.join(MOBILE_SRC, 'components', f)),
      ...fs.readdirSync(path.join(MOBILE_SRC, 'lowcode')).filter((f) => /\.tsx$/.test(f))
        .map((f) => path.join(MOBILE_SRC, 'lowcode', f)),
    ];
    /** Every opening tag of `<Name` in a file, as {tag, at, line}. */
    const tagsOf = (src, name) => {
      const out = [];
      for (let i = src.indexOf(`<${name}`); i >= 0; i = src.indexOf(`<${name}`, i + 1)) {
        // A real element start: `<Text` must not also match `<TextInput`.
        if (/[A-Za-z0-9_]/.test(src[i + name.length + 1] || '')) continue;
        const end = jsxTagEnd(src, i);
        if (end < 0) continue;
        out.push({ tag: src.slice(i, end + 1), at: i, end, line: lineAt(src, i) });
      }
      return out;
    };

    // --- Every text box is NAMED (WCAG 4.1.2, 3.3.2, Level A) --------------
    //
    // The shared Field in components/ui.tsx names its input from the same
    // `label` it draws, and has done since the first pass. The 43 boxes this
    // caught were the ones written raw: a <FieldLabel> above and a <TextInput>
    // below, which LOOKS like a labelled field and is not one. FieldLabel
    // renders a <Text>, React Native Web renders that as a <div>, and there is
    // no htmlFor, no nesting and no runtime pairing pass in this app, so the
    // caption and the box are related by nothing but vertical position. Every
    // one of them announced as "edit, blank", across 17 screens, including the
    // service-request location box, which has no visible caption at all and was
    // named only by a placeholder that disappears as soon as anybody types.
    //
    // Asserted on the raw TextInput rather than on the screens, because a fix
    // that routes a field through the shared Field satisfies it too, which is
    // the better fix and must not be made to look like a regression.
    {
      const anonymous = [];
      for (const file of residentFiles) {
        const src = stripSource(read(file));
        for (const { tag, line } of tagsOf(src, 'TextInput')) {
          if (/accessibilityLabel\s*=|aria-label\s*=|aria-labelledby\s*=|a11y-ok:/.test(tag)) continue;
          anonymous.push(`${path.basename(file)}:${line}`);
        }
      }
      if (anonymous.length) {
        fail(`These text boxes have no accessible name of their own, so a screen reader announces "edit, blank" and the person cannot tell which box they are in:\n      ${anonymous.join('\n      ')}\n      A <FieldLabel> above the box does NOT name it: it renders a <Text>, React Native Web renders that as a <div>, and nothing associates the two (WCAG 4.1.2 Name Role Value, 3.3.2 Labels or Instructions). Give each one an accessibilityLabel matching the caption a sighted user reads, or route it through the shared Field in components/ui.tsx, which does it for you.`);
      } else {
        pass('Every text box in the resident app is named where it is written, including the ones with no visible caption.');
      }
    }

    // --- A control with a state SAYS so (WCAG 1.4.1, 4.1.2) ----------------
    //
    // Found by the shape that produces it rather than by a list: this app draws
    // a chosen or ticked control by adding a variant style named for the state
    // (`styles.optOn`, `styles.cellSel`, `styles.chipOff`) on a condition. That
    // conditional IS the state, and it reached the user as a background colour
    // and nothing else: colour alone (WCAG 1.4.1 Use of Colour, Level A), with
    // nothing in the accessibility tree at all (WCAG 4.1.2), because
    // accessibilityState is not mapped. The list it caught was every tick box,
    // every dropdown option, every day of both calendars, both Yes/No pairs,
    // the two 0-to-10 satisfaction scales, the venue chooser, the day-of-week
    // chips, the time-slot rows and the repeat-scope pills.
    //
    // Any of the five states is accepted, because which one is right depends on
    // the control: aria-checked for a tick box or a radio, aria-selected for a
    // tab, aria-expanded for something that opens, aria-pressed for a toggle,
    // aria-current for "the one you are on".
    {
      const STATE_ATTR = /aria-(checked|expanded|selected|pressed|current)\s*=/;
      const VARIANT_STYLE = /styles\.\w*(On|Off|Sel|Selected|Active)\b/;
      const stateless = [];
      for (const file of residentFiles) {
        const src = stripSource(read(file));
        const tags = tagsOf(src, 'Pressable');
        for (const { tag, at, end, line } of tags) {
          // The variant style may sit on the control itself (`style={[styles.yn,
          // on && styles.ynOn]}`) or on something it contains (the little square
          // inside a CheckRow), so look at the whole control. Stop at the next
          // Pressable: a nested one is judged on its own.
          const close = src.indexOf('</Pressable>', end);
          const next = src.indexOf('<Pressable', at + 1);
          const whole = (close >= 0 && close - end < 1500 && (next < 0 || next > close))
            ? src.slice(at, close + 12) : tag;
          if (!VARIANT_STYLE.test(whole)) continue;
          if (STATE_ATTR.test(tag) || /a11y-ok:/.test(tag)) continue;
          stateless.push(`${path.basename(file)}:${line}`);
        }
      }
      if (stateless.length) {
        fail(`These controls draw themselves differently when they are on, and say so nowhere else:\n      ${stateless.join('\n      ')}\n      The selected or ticked state is a colour and nothing more (WCAG 1.4.1 Use of Colour, Level A), and React Native Web 0.19 does not map accessibilityState, so it never reaches the accessibility tree either (WCAG 4.1.2). Add the state that fits the control (aria-checked on a checkbox or radio, aria-selected on a tab, aria-expanded on something that opens, aria-pressed on a toggle), written out as an aria-* attribute, the way the notification chips are. accessibilityState alone changes nothing on the web build a council runs.`);
      } else {
        pass('Every resident control that looks different when it is on also says that it is on.');
      }
    }

    // --- A <Text onPress> is a control, so it needs a role (WCAG 2.1.1) ----
    //
    // React Native Web wires onPress to onClick and does NOTHING else. It emits
    // a tabIndex only for the roles button, checkbox, link, radio and switch, so
    // a <Text onPress> with no role reaches the browser as a plain <div>: mouse
    // and touch only, invisible to the keyboard and to the buttons rotor.
    //
    // The existing Pressable scan above cannot see these, because a Pressable at
    // least gets a tabIndex for free, which is what made this the quieter half
    // of the same defect: the repeat-scope control on a venue booking was the
    // one instance, and a keyboard-only resident who could not reach it had
    // their change applied to the default, "this one", whatever they intended.
    {
      const roleless = [];
      for (const file of residentFiles) {
        const src = stripSource(read(file));
        for (const { tag, line } of tagsOf(src, 'Text')) {
          if (!/onPress/.test(tag)) continue;
          if (/accessibilityRole|(?<![A-Za-z])role=|a11y-ok:/.test(tag)) continue;
          roleless.push(`${path.basename(file)}:${line}`);
        }
      }
      if (roleless.length) {
        fail(`These are text that can be pressed, with no role:\n      ${roleless.join('\n      ')}\n      React Native Web wires onPress to onClick and emits a tabIndex only for the roles button, checkbox, link, radio and switch, so with no role this is a plain <div> a keyboard cannot reach and a screen reader announces as a run of text (WCAG 2.1.1 Keyboard, Level A; 4.1.2). Give it accessibilityRole, or make it a Pressable.`);
      } else {
        pass('Every pressable piece of text in the resident app declares what it is.');
      }
    }

    // --- The shared Button is really disabled (WCAG 1.4.1, 4.1.2) ----------
    //
    // It said it was disabled in two ways and neither reached the browser. It
    // dropped the handler (`onPress={off ? undefined : onPress}`), which makes a
    // control that silently does nothing when it is activated, and it set
    // accessibilityState, which React Native Web ignores. So the only remaining
    // cue was 55 percent opacity: colour alone (WCAG 1.4.1), on something that
    // still reported itself as an ordinary enabled button and still took a tab
    // stop (WCAG 4.1.2). Eight controls in seven screens, the venue wizard's
    // Continue among them, the one whose own source comment says that "a screen
    // that simply refuses to move on reads as a broken app".
    //
    // Passing `disabled` to the Pressable is the fix: React Native Web's
    // Pressable sets aria-disabled from that prop and takes the element out of
    // the tab order. Checked inside the Button's own tag, because the word
    // `disabled` appears in this component several times over.
    {
      const src = stripSource(read(path.join(MOBILE_SRC, 'components/ui.tsx')));
      // From this component's own declaration to the next one. A brace-counting
      // scan would stop at the `}` that closes the destructured props, which is
      // at column 0 and several lines above the Pressable.
      const from = src.indexOf('export function Button(');
      const to = from < 0 ? -1 : src.indexOf('export function ', from + 1);
      const btn = from < 0 ? '' : src.slice(from, to < 0 ? src.length : to);
      const pressable = tagsOf(btn, 'Pressable')[0] || null;
      if (!pressable) {
        fail('components/ui.tsx no longer has a Button rendering a Pressable. Every button in the resident app comes from here.');
      } else if (!/(^|\s)disabled=\{/.test(pressable.tag)) {
        fail('The shared Button no longer passes `disabled` to its Pressable. Dropping the onPress handler is not the same thing: React Native Web sets aria-disabled and removes the tab stop from that prop and nothing else, and it ignores accessibilityState entirely, so a disabled button goes back to being a focusable role="button" with no aria-disabled whose only "off" cue is 55 percent opacity, i.e. colour alone, on a control that silently does nothing when it is activated (WCAG 1.4.1, 4.1.2).');
      } else if (!/aria-busy=/.test(pressable.tag)) {
        fail('The shared Button no longer says when it is busy. A button that has been pressed and is waiting on the council\'s server looks different and announces identically (WCAG 4.1.2).');
      } else {
        pass('A disabled resident Button is disabled to the browser, not merely faded, and a busy one says so.');
      }
    }
  }

  /* =========================================================================
   * WHAT THE ACCESSIBILITY TREE SAID THAT axe COULD NOT
   * =========================================================================
   * A second pass, in September 2026, read Chromium's ACCESSIBILITY TREE over
   * CDP (Accessibility.getFullAXTree) on both running applications, rather than
   * running rules against the DOM. That tree is the structure assistive
   * technology actually consumes: the COMPUTED NAME of every control, its role
   * and its state, and the order the tree is walked in.
   *
   * Every defect guarded below passed axe. Each is a thing that IS present — a
   * name, a heading, a role — but that says the wrong thing, and a rule looking
   * for presence cannot tell the difference. That is also the class of defect
   * nobody catches in review, which is why it is asserted here.
   * ===================================================================== */

  // --- A name the icon font happened to render (WCAG 4.1.2, Level A) -------
  // The "Create an account" screen's back button reached the tree with an
  // accessible name of exactly one codepoint, U+EB2A — out of Ionicons' PRIVATE
  // USE range. axe's button-name rule passes it, because the name is not empty.
  // A screen reader announces "button" and a character it cannot pronounce, and
  // a voice-control user has no word to say. Eleven controls in the resident app
  // were in that state, including both month arrows on the venue and waste
  // booking calendars and all five stars on the feedback form.
  //
  // The test is the SHAPE that produces it — an interactive element whose only
  // content is an icon and which gives no name of its own — not a list of the
  // eleven, because the twelfth is the one that will be written next.
  {
    const iconOnly = [];
    const ICON = /<(Ionicons|MaterialIcons|MaterialCommunityIcons|FontAwesome|Feather|svg)\b/;
    const searchFiles = [
      ...mobileScreens.map((f) => path.join(MOBILE_SRC, 'screens', f)),
      ...fs.readdirSync(path.join(MOBILE_SRC, 'components')).filter((f) => /\.tsx$/.test(f))
        .map((f) => path.join(MOBILE_SRC, 'components', f)),
      ...webFiles.map((f) => path.join(WEB_SRC, f)),
    ];
    for (const file of searchFiles) {
      const src = read(file);
      for (const kind of ['Pressable', 'button', 'TouchableOpacity']) {
        for (let i = src.indexOf(`<${kind}`); i >= 0; i = src.indexOf(`<${kind}`, i + 1)) {
          // A real element start: `<button` must not also match `<buttonish`.
          if (/[A-Za-z0-9_]/.test(src[i + kind.length + 1] || '')) continue;
          const end = jsxTagEnd(src, i);
          if (end < 0) continue;
          const tag = src.slice(i, end + 1);
          if (/\/>\s*$/.test(tag)) continue;                        // self-closing
          const close = src.indexOf(`</${kind}>`, end);
          if (close < 0 || close - end > 900) continue;             // too big to reason about
          const inner = src.slice(end + 1, close);
          if (/<(Pressable|button|TouchableOpacity)\b/.test(inner)) continue;  // nested; the inner one is judged on its own
          if (!ICON.test(inner)) continue;
          // Anything at all the browser could build a name out of?
          if (/<Text\b|<span\b/.test(inner)) continue;
          if (inner.replace(/<[^>]*>/g, ' ').replace(/\{[\s\S]*?\}/g, ' ').trim()) continue;
          if (/accessibilityLabel\s*=|aria-label\s*=|aria-labelledby\s*=|title\s*=|a11y-ok:/.test(tag)) continue;
          iconOnly.push(`${path.basename(file)}:${src.slice(0, i).split('\n').length}`);
        }
      }
    }
    if (iconOnly.length) {
      fail(`These controls contain nothing but an icon and give no name of their own, so their accessible name is whatever glyph the icon font renders — in this codebase a private-use codepoint that a screen reader cannot pronounce and a voice-control user cannot say:\n      ${[...new Set(iconOnly)].join('\n      ')}\n      axe passes every one of them, because a name IS present. Add accessibilityLabel (React Native) or aria-label (web).`);
    } else {
      pass('No control in either app takes its accessible name from an icon glyph.');
    }
  }

  // --- The two screens a signed-out resident can reach (WCAG 1.3.1, 2.4.1) --
  // The resident app's heading fix went into AppHeader — and Sign in and Create
  // an account do not use AppHeader. So the app's front door, the only two
  // screens a person without an account can reach, exposed no heading of any
  // level: measured, sixty nodes in the tree and not a heading among them.
  // Neither exposed a landmark either, and a React Native surface has no skip
  // link to offer instead.
  {
    const gates = ['SignInScreen.tsx', 'RegisterScreen.tsx'];
    const noHeading = gates.filter((f) => !/accessibilityRole="header"/.test(read(path.join(MOBILE_SRC, 'screens', f))));
    const noMain = gates.filter((f) => !/role="main"/.test(read(path.join(MOBILE_SRC, 'screens', f))));
    if (noHeading.length) {
      fail(`${noHeading.join(' and ')} expose no heading. These are the only screens a resident who is not signed in can reach, so they are what a member of the public meets first — and they do not use AppHeader, so a fix made there never reaches them (WCAG 1.3.1).`);
    } else if (noMain.length) {
      fail(`${noMain.join(' and ')} declare no main landmark, so there is no way past the header for somebody navigating by landmark and no skip link to offer instead (WCAG 2.4.1).`);
    } else {
      pass('The resident app’s signed-out screens each carry a heading and a main landmark.');
    }
    // Screen.tsx renders its body two ways — a ScrollView for an ordinary
    // screen and a plain View for one that manages its own list — so BOTH have
    // to carry the landmark. Checking that the string appears at all would pass
    // with the scrolling half, which is most screens, silently unlandmarked.
    const screenWrap = read(path.join(MOBILE_SRC, 'components/Screen.tsx'));
    if ((screenWrap.match(/role="main"/g) || []).length < 2 || !/role="banner"/.test(appHeader)) {
      fail('The resident app no longer marks its header as `banner` and its body as `main`. Those are the only two landmarks it has; without them a screen-reader user re-reads the same three header controls at the top of every screen (WCAG 2.4.1).');
    } else {
      pass('Every signed-in resident screen exposes a banner and a main landmark.');
    }
  }

  // --- The staff sign-in screen (WCAG 1.3.1, 2.4.1) ------------------------
  // The same shape in the other app: the <h1> went into ScreenTitleBar, which
  // Login.tsx does not render. The first page of the product exposed 22 nodes,
  // no heading and no landmark.
  {
    const login = read(path.join(WEB_SRC, 'Login.tsx'));
    if (!/<h1[\s>]/.test(login)) {
      fail('The staff sign-in screen has no <h1>. It does not use ScreenTitleBar, so the heading every other screen gets does not reach it — and it is the first page every member of staff sees (WCAG 1.3.1).');
    } else if (!/<main[\s>]/.test(login)) {
      fail('The staff sign-in screen has no <main>, so it exposes no landmark at all (WCAG 2.4.1).');
    } else {
      pass('The staff sign-in screen carries a heading and a main landmark.');
    }
  }

  // --- Heading LEVELS, not just headings (WCAG 1.3.1, Level A) -------------
  // React Native Web renders EVERY `accessibilityRole="header"` at aria-level 1.
  // Marking the Home screen's three section titles as headings therefore gave
  // that screen four competing level-1 headings — measured — which is worse than
  // the flat run it replaced: a heading list saying the page has four titles is
  // wrong, where no headings at all was merely empty. Anything that is not the
  // screen's own title has to state its level.
  {
    const levelless = [];
    // Comments out first: this file explains the defect in prose that quotes
    // the very attribute it is looking for, and a scan that does not strip
    // comments reports the explanation as the bug. The line-preserving variant of
    // the shared stripper, because the failure below names a line. The copy that
    // used to sit here replaced a comment with spaces INCLUDING its newlines, so
    // every line number it printed was smaller than the real one by however many
    // lines of comment came before it — and it left `//` comments standing
    // altogether.
    const stripJsxComments = codeKeepingLines;
    /* EVERY .tsx under src, not just screens/ and components/.
       This scan used to name those two folders, and it missed the one heading in
       the app that does not state its level: startup/Bootstrap.tsx's "Can't reach
       <council>", which is the screen a resident sees when the app cannot reach
       their council at all. Two things had to go wrong for that to hide, and both
       had: the folder was outside the list, and the 35 lines of that file it lives
       in were being swallowed by the comment stripper anyway. A folder list is a
       discovery-based check that finds nothing and passes silently, which is the
       failure mode that lets a suite rot — so it walks the tree instead, and a
       file added in a new folder tomorrow is covered. */
    const files = [];
    (function walkTsx(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { walkTsx(path.join(dir, e.name)); continue; }
        if (/\.tsx$/.test(e.name)) files.push([path.relative(MOBILE_SRC, dir), e.name]);
      }
    })(MOBILE_SRC);
    if (files.length < 60) {
      fail(`Only ${files.length} resident .tsx files were found under apps/mobile/src, so this heading-level scan has lost sight of the app and is asserting almost nothing. Fix the walk rather than leaving a check that passes because it read nothing.`);
    }
    for (const [dir, f] of files) {
      // AppHeader owns the screen title and is the one legitimate implicit
      // level 1. Every other heading in the app — including the titles of the
      // two signed-out screens, which do not use AppHeader — states its level
      // explicitly, so the outline is written down rather than inferred from
      // a React Native Web default that has already been wrong once.
      if (f === 'AppHeader.tsx') continue;
      const src = stripJsxComments(read(path.join(MOBILE_SRC, dir, f)));
      for (let i = src.indexOf('accessibilityRole="header"'); i >= 0; i = src.indexOf('accessibilityRole="header"', i + 1)) {
        const open = src.lastIndexOf('<', i);
        const end = jsxTagEnd(src, open);
        const tag = end > 0 ? src.slice(open, end + 1) : '';
        if (!/aria-level=/.test(tag)) levelless.push(`${f}:${src.slice(0, i).split('\n').length}`);
      }
    }
    if (levelless.length) {
      fail(`These headings declare no aria-level:\n      ${[...new Set(levelless)].join('\n      ')}\n      React Native Web makes every accessibilityRole="header" a level 1, so a heading that does not say otherwise competes with the screen’s own title, and a screen reader’s heading list reports several titles for one page. AppHeader’s screen title is the one implicit level 1; every other heading — the signed-out screens’ own titles included — states its level with aria-level.`);
    } else {
      pass('Every resident heading below the screen title states its level, so the app has an outline rather than a list of titles.');
    }
  }

  // --- The drawer scrim is not a tab stop (WCAG 2.4.3, 4.1.2) --------------
  // The scrim carries no ROLE deliberately, and that half of the decision was
  // right. It was still FOCUSABLE, because React Native Web makes every
  // Pressable focusable whether it asks to be or not — so the open menu held a
  // full-screen <div tabindex="0"> with no role and no label, in the tab order,
  // whose computed name was the whole drawer run together: "Jean, GloriaHome
  // NotificationsService Requests…". Measured in the tree; invisible on screen.
  if (!/tabIndex=\{-1\}[\s\S]{0,140}styles\.scrim|styles\.scrim[\s\S]{0,140}tabIndex=\{-1\}/.test(appHeader)) {
    fail('The resident drawer’s scrim is back in the tab order. React Native Web makes every Pressable focusable, so without tabIndex={-1} a keyboard user tabs onto a full-screen element that is not a control, and a screen reader reads the entire menu aloud as one unnamed run of text (WCAG 4.1.2). Click-to-close needs no tabindex.');
  } else {
    pass('The resident drawer’s scrim closes the menu on a tap and stays out of the tab order.');
  }

  // --- A full-screen overlay covers the screen for AT too (WCAG 4.1.2) -----
  // useDialog fixed the DRAWERS. PageShell is the other overlay — every
  // menu-launched action screen, the migration wizard, the field designer, and
  // every record page opened from a register, the governance meeting and its
  // running sheet among them. It covers the register completely on the display
  // and covered nothing at all in the accessibility tree: with the meeting
  // screen open, 686 exposed nodes and TWO level-1 headings, so heading
  // navigation offered two pages at once and the virtual cursor could walk off
  // the record into a screen nobody could see. After: 463 nodes and one heading
  // — the record plus the left menu, which is spared on purpose (below).
  {
    const dialogSrc = read(path.join(WEB_SRC, 'Dialog.tsx'));
    // The CALL, not the mention: ScreenChrome.tsx names useCoveredInert in its
    // import and again in the comment explaining why it is there, so looking for
    // the word passes a file that has stopped calling it.
    if (!/export function useCoveredInert/.test(dialogSrc) || !/useCoveredInert\(shell\)/.test(chrome)) {
      fail('PageShell no longer takes what it covers out of the accessibility tree. Every full-page overlay in the staff app — the action screens, the migration wizard, the field designer, the governance meeting and its running sheet — goes back to exposing the register behind it, complete with a second <h1> (WCAG 4.1.2).');
    } else if (!/const NAV = 'nav, \[role="navigation"\]'/.test(dialogSrc)
               || !/if \(el\.matches\(NAV\)\) return;/.test(dialogSrc)
               || !/if \(el\.querySelector\(NAV\)\)[\s\S]{0,220}neutralise\(child\)/.test(dialogSrc)) {
      fail('useCoveredInert no longer spares the navigation, or no longer DESCENDS into the element that holds it. Both halves matter. Sparing it is the difference between a fix and a keyboard trap: the migration wizard and the field designer have NO close control of their own — the left menu IS the way out of them — so marking it inert seals a keyboard user inside a screen they cannot leave (WCAG 2.1.2, No Keyboard Trap, Level A). Descending is the difference between a fix and a no-op: the shell wraps the sidebar and the content area in ONE flex row, so a rule that skips any element containing a nav skips the whole application, and the covered register comes straight back into the tree.');
    } else {
      pass('A full-page overlay hides what it covers from assistive technology, and leaves the menu — the only way out of some of them — reachable.');
    }
  }

  // --- An open dialog still has an outline (WCAG 1.3.1) --------------------
  // While a drawer is open everything else is inert, so the drawer is the whole
  // of what a screen reader can see. Measured, it contained NO heading of any
  // level: the dialog announced its name once on entry and then the user had no
  // structure at all inside a form that can run to forty fields. Heading
  // navigation did nothing in exactly the state where the work happens.
  {
    const drawer = read(path.join(WEB_SRC, 'Drawer.tsx'));
    if (!/<h1 id=\{titleId\}/.test(drawer)) {
      fail('The Drawer’s title is no longer a heading. While a drawer is open the rest of the page is inert, so this is the only heading a screen-reader user can reach — without it every action screen in the product is a form with no structure (WCAG 1.3.1).');
    } else if (!/lead=\{onBack/.test(drawer)) {
      fail('The Drawer’s page-mode Back button is inside the title again, so it lands inside the <h1>: the governance meeting page announced as "left arrow MTG-00002 — Ordinary Council Meeting", with the arrow read as part of the heading.');
    } else if ((drawer.match(/aria-label="Back"/g) || []).length < 2) {
      fail('A Back button in Drawer.tsx has lost its aria-label, so its accessible name is the "←" character and nothing else (WCAG 4.1.2).');
    } else {
      pass('An open drawer carries its own heading, and its Back button is named and sits beside the title rather than inside it.');
    }
  }

  // --- A sort control says that it sorts (WCAG 4.1.2, 2.5.3) --------------
  // `title` becomes a DESCRIPTION, and a description is the one channel screen
  // readers disagree about — reported only in some modes and some settings, and
  // never to a voice-control user, who can say only what is on screen. Measured
  // in the tree, the accessible NAME of every column-sort button on every
  // register was the bare column label: "Action, button", "Item, button".
  // Nothing a user reliably hears mentioned sorting at all.
  {
    const grid = read(path.join(WEB_SRC, 'GridChrome.tsx'));
    if (!/aria-label=\{typeof c\.label === 'string' \? `Sort by \$\{c\.label\}`/.test(grid)) {
      fail('The register column-sort buttons no longer name what they do. Their accessible name falls back to the column label alone — "Action, button" — and the word "sort" survives only in a title attribute, which is the channel screen readers are least consistent about and which voice control never sees (WCAG 4.1.2).');
    } else if (!/aria-sort=/.test(grid)) {
      fail('The register column headers no longer carry aria-sort, so nothing tells a screen-reader user which column the table is currently sorted by.');
    } else {
      pass('Every column-sort control says it sorts and by what, and the header still reports the current order.');
    }
  }

  // --- The page title follows the screen you are ON (WCAG 2.4.2) ----------
  // React Navigation's stack keeps the screen you came FROM mounted underneath,
  // so a title set in a mount effect fires once on the way in and never again.
  // Measured: go to Notifications, press Back, and the page is Home while the
  // document title — and the first thing a screen reader announces after Back —
  // still said "Notifications".
  // Past the import line, which also contains the word.
  if (!/useFocusEffect\(/.test(appHeader.replace(/^import[^\n]*\n/gm, ''))) {
    fail('The resident app sets its document title on MOUNT again. React Navigation leaves the previous screen mounted, so pressing Back leaves the title naming the screen the resident has just left — which is the first thing a screen reader reads after that navigation (WCAG 2.4.2). It has to run on focus.');
  } else {
    pass('The resident app’s document title follows the screen in view, in both directions.');
  }

  // --- The sign-in fields are NAMED IN THE MARKUP (WCAG 4.1.2, 3.3.2) ------
  //
  // The staff app writes its labels as siblings and a11y.ts pairs them at
  // runtime (see "Controls are named" above). That is the right trade for ~1,200
  // fields in 121 files. It is the wrong trade for exactly two, on the screen
  // that renders before the rest of the app exists: audited on the running
  // build, the council's username and password boxes announced as "edit text"
  // twice, with no way to tell which was which. A field whose accessible name
  // depends on a MutationObserver having already run is a field with no name at
  // all whenever that pass is late, moved or removed, and this is the first
  // screen of the product.
  //
  // So every control on this ONE screen has to be named where it is written:
  // either by a real <label htmlFor> pointing at its id, or (where the design
  // carries no visible caption, as on the two-step code box) by an aria-label.
  {
    const loginSrc = read(path.join(WEB_SRC, 'Login.tsx'));
    const labelled = new Set([...loginSrc.matchAll(/htmlFor="([^"]+)"/g)].map((m) => m[1]));
    const anonymous = [];
    for (let i = loginSrc.indexOf('<input'); i >= 0; i = loginSrc.indexOf('<input', i + 1)) {
      const end = jsxTagEnd(loginSrc, i);
      if (end < 0) continue;
      const tag = loginSrc.slice(i, end);
      if (/aria-label=|aria-labelledby=/.test(tag)) continue;
      const id = /\sid="([^"]+)"/.exec(tag);
      if (id && labelled.has(id[1])) continue;
      // Named by what it is, not by where it is: a line number moves.
      anonymous.push(/autoComplete="([^"]+)"/.exec(tag)?.[1] || /type="([^"]+)"/.exec(tag)?.[1] || 'text');
    }
    if (anonymous.length) {
      fail(`These fields on the staff sign-in screen have no accessible name of their own (${anonymous.join(', ')}). A screen reader announces "edit text" and the person cannot tell which box they are in, on the first page of the product (WCAG 4.1.2 Name Role Value, 3.3.2 Labels or Instructions). Give each one an id and point a <label htmlFor> at it, or an aria-label where there is no visible caption to associate.`);
    } else {
      pass('Every box on the staff sign-in screen is named in the markup itself, not by a runtime pass that may not have run yet.');
    }
  }

  // --- A live region has to EXIST BEFORE IT HAS ANYTHING TO SAY (4.1.3) ----
  //
  // This is the defect that makes an accessibility fix look done and leaves it
  // doing nothing, which is why it is asserted rather than trusted. Assistive
  // technology announces a live region by watching a node it is ALREADY
  // tracking and noticing its contents change. A node that arrives with its
  // message already inside it was not being tracked a moment ago, so there is
  // no change to notice, and the announcement never happens. Written as
  //
  //     {msg && <div role="status">{msg}</div>}
  //
  // the region and its first message mount together, every time, and the region
  // is silent for exactly the message that mattered most. The fix is to mount
  // the container empty on the first render and write into it.
  //
  // Checked on the two screens it was found on, over source with comments
  // stripped, because this file and those two both discuss the anti-pattern in prose
  // that quotes it, and a scan that reads comments reports the explanation as
  // the bug.
  {
    // The line-preserving variant of the one shared stripper, because offsets in
    // the stripped text are compared with each other below.
    const stripComments = codeKeepingLines;
    const offenders = [];
    for (const file of ['Login.tsx', 'EdrmsDropFolder.tsx']) {
      const src = stripComments(read(path.join(WEB_SRC, file)));
      for (const m of src.matchAll(/\srole="(?:status|alert)"/g)) {
        const open = src.lastIndexOf('<', m.index);
        if (open < 0) continue;
        // Back over whitespace and any wrapping "(" to whatever renders the tag.
        let j = open - 1;
        while (j >= 0 && /[\s(]/.test(src[j])) j -= 1;
        if (j >= 1 && src[j] === '&' && src[j - 1] === '&') {
          offenders.push(`${file}: ${src.slice(open, open + 56).replace(/\s+/g, ' ')}…`);
        }
      }
    }
    if (offenders.length) {
      fail(`These live regions are mounted together with their first message, so assistive technology never announces them (WCAG 4.1.3):\n      ${offenders.join('\n      ')}\n      Mount the region on the first render and put the condition INSIDE it: <div role="status" aria-live="polite">{msg && …}</div>.`);
    } else {
      pass('Every status and alert region on the sign-in and EDRMS drop-folder screens is in the DOM before it has anything to say.');
    }
  }

  // --- A control nobody can use is not shown at all (WCAG 3.2.4 / 2.4.3) ---
  //
  // The EDRMS drop folder is READABLE on disposal.view OR admin.config, because
  // a records officer has to be able to answer "where is that document". Both
  // bulk routes need admin.config AND migration.run. Eight of the eighteen
  // seeded roles were therefore given the whole selection apparatus (a tick box
  // on every row, a select-all, a running count and two buttons) that could
  // never be anything but greyed out: fourteen extra tab stops per page of the
  // list, in front of a dead end, with no sentence anywhere saying why.
  //
  // Asserted against the CONTROLLER, not against a remembered pair of words, so
  // that changing what the API requires fails here rather than quietly leaving
  // the screen offering something it will be refused for.
  {
    const edrms = read(path.join(WEB_SRC, 'EdrmsDropFolder.tsx'));
    const app = read(path.join(WEB_SRC, 'App.tsx'));
    const ctrl = read(path.join(ROOT, 'apps/api/src/edrms/edrms.controller.ts'));
    const requireWrite = (/private requireWrite[\s\S]*?\n {2}\}/.exec(ctrl) || [''])[0];
    const needed = ['admin.config', 'migration.run'].filter((p) => requireWrite.includes(p));
    const passedTo = (/selection=\{([^}]*)\}/.exec(edrms) || [, ''])[1];
    const gate = (/<EdrmsDropFolder[^>]*canConfigure=\{([^}]*(?:\}[^}]*)?)\}\s*\/>/.exec(app) || [, ''])[1];

    if (needed.length !== 2) {
      fail(`edrms.controller.ts's requireWrite no longer asks for admin.config and migration.run (found: ${needed.join(', ') || 'neither'}). The drop-folder screen gates its tick boxes on that exact pair, so the two have drifted apart. Decide which is right and change both.`);
    } else if (!/canConfigure/.test(passedTo)) {
      fail(`The EDRMS queue passes \`selection={${passedTo.trim()}}\` unconditionally, so every role that can READ this screen is given tick boxes, a select-all and two bulk buttons that the API will refuse. A control a user can never use should not be in their tab order at all. Gate it on canConfigure, which is the same admin.config + migration.run pair requireWrite asks for.`);
    } else if (!needed.every((p) => gate.includes(p))) {
      fail(`App.tsx builds the drop folder's canConfigure from \`${gate.trim()}\`, which is not the ${needed.join(' + ')} pair the bulk endpoints require. The screen would then offer controls the API refuses, or hide controls it would have allowed.`);
    } else {
      pass('The EDRMS drop folder offers its tick boxes and bulk buttons only to the roles the bulk endpoints actually accept.');
    }

    // --- And focus is put somewhere afterwards (WCAG 2.4.3) ---------------
    // A bulk action re-reads the queue, so every row and the button that was
    // pressed are replaced. The browser's answer to "the focused element has
    // gone" is the document body, which puts a keyboard user at the TOP of a
    // very long screen with no announcement and a long tab back to the list.
    // Looked for in the `finally`, not merely somewhere in the function: doSkip
    // also moves focus when it refuses an empty reason, and a check loose
    // enough to accept that would pass a version that had stopped moving focus
    // after the action itself, which is the one that re-renders the list.
    const lost = ['doRequeue', 'doSkip'].filter((fn) => {
      const body = (new RegExp(`const ${fn} = async \\(\\) => \\{[\\s\\S]*?\\n {2}\\};`).exec(edrms) || [''])[0];
      const fin = (/finally \{([^}]*)\}/.exec(body) || [, ''])[1];
      return !/focusAfterBulk\(/.test(fin);
    });
    if (lost.length) {
      fail(`${lost.join(' and ')} in EdrmsDropFolder.tsx ${lost.length === 1 ? 'acts' : 'act'} on the selection, re-renders the list and then leaves focus wherever the browser drops it, which is the top of the document (WCAG 2.4.3 Focus Order). Move focus deliberately to the region that reports what happened.`);
    } else if (!/ref=\{bulkResultRef\} tabIndex=\{-1\}/.test(edrms) || !/ref=\{noticeRef\} tabIndex=\{-1\}/.test(edrms)) {
      fail('The EDRMS bulk-action focus destinations are no longer focusable. focusAfterBulk sends focus to the result region (or, when the action was refused, to the notice block at the top); both need tabIndex={-1} to receive it and neither may become a tab stop of its own.');
    } else {
      pass('After an EDRMS bulk action, focus lands on the sentence saying what happened, not back at the top of the page.');
    }
  }
}

// ---------------------------------------------------------------------------
// "Add to Home Screen" on iOS, and the one number that justifies it
// ---------------------------------------------------------------------------
// On iOS, web push works ONLY after the resident has tapped Share → Add to Home
// Screen, and there is no API that lets an app detect that or ask for it. So on
// iPhone every notification a council configures — bin day changed, your request
// is closed — silently reaches nobody running the app in a Safari tab, and
// neither side is told. That single gap is the whole of the argument for putting
// this app in the App Store (NATIVE-APP.md), and a card explaining it costs an
// afternoon against a developer account, a store review on every fix, and
// residents who update when they feel like it.
//
// Two things below are guarded, and the second matters more than the first.
//
//   1. WHO SEES THE CARD. Shown on an iPhone in Safari that has not installed
//      the app and has not dismissed the card; shown NOWHERE else. Android has a
//      real install prompt of its own and desktop has no home screen, so a card
//      explaining a Safari menu there is noise, and noise in a council's app is
//      a support call.
//
//   2. WHAT IS MEASURED. This is a resident app: whatever is recorded is
//      recorded about members of the public who had no say in it. The question
//      worth asking — "what share of opens are installed?" — is answerable by a
//      COUNT, so a count is all that exists. The protection is the SHAPE of the
//      data, not a policy written beside it, and the checks below are what stops
//      the shape from quietly changing into a log.
console.log('\n  Add to Home Screen (iOS) and the reach counter');
{
  const MOBILE_SRC = path.join(ROOT, 'apps/mobile/src');
  const prompt = read(path.join(MOBILE_SRC, 'components/InstallPrompt.tsx'));
  const home = read(path.join(MOBILE_SRC, 'screens/HomeScreen.tsx'));
  const portalApi = read(path.join(MOBILE_SRC, 'api/portal.ts'));
  const migration = read(path.join(ROOT, 'db/migrations/0210_resident_app_reach.sql'));
  const controller = read(path.join(ROOT, 'apps/api/src/portal/portal.controller.ts'));
  const service = read(path.join(ROOT, 'apps/api/src/portal/portal.service.ts'));

  // --- 1. The card is shown to iOS Safari, and to nothing else --------------
  {
    const missing = [];
    if (!/navigator\?\.standalone === true|navigator\.standalone === true/.test(prompt)) missing.push('navigator.standalone (the ONLY reliable installed test on iOS before 16.4)');
    if (!/display-mode: standalone/.test(prompt)) missing.push("matchMedia('(display-mode: standalone)') (the standard test, and the only one on iPadOS in some configurations)");
    if (!/maxTouchPoints/.test(prompt)) missing.push('the maxTouchPoints check (iPadOS reports itself as "MacIntel"; a Mac with a touch screen does not exist)');
    if (!/CriOS/.test(prompt)) missing.push('the non-Safari iOS browser exclusion (their share sheets differ, and a page saved from them does not get the standalone push behaviour the card promises)');
    if (missing.length) {
      fail(`The iOS install card's detection has lost:\n      ${missing.join('\n      ')}\n      Each omission shows the card to somebody it cannot help, or hides it from somebody it can.`);
    } else if (!/isIos\(\) && isSafari\(\) && !isInstalled\(\)/.test(prompt)) {
      fail('The install card no longer requires all three of iOS, Safari and not-already-installed together. Android has its own one-tap install prompt and desktop has no home screen; a card explaining a Safari menu on either is noise in a council’s app, which is a support call.');
    } else if (!/DISMISSED_KEY/.test(prompt) || !/setItem\(DISMISSED_KEY/.test(prompt)) {
      fail('The install card no longer remembers being dismissed. It is a one-time card; one that comes back is an advertisement.');
    } else if (!/<InstallPrompt \/>/.test(home)) {
      fail('The install card is no longer rendered on the Home screen, so nothing tells an iPhone resident why their notifications never arrive.');
    } else {
      pass('The "Add to Home Screen" card appears on an iPhone in Safari that has not installed the app, stays dismissed once dismissed, and appears nowhere else.');
    }
  }

  // --- 2. The measurement is a count, and cannot become anything else -------
  // Guarded at all four points it passes through, because it only takes one of
  // them to turn a counter into a record of people.
  {
    // (a) The CLIENT can only send two coarse enums. There is no third argument
    //     to put an identifier in.
    const call = (portalApi.match(/appReach:[^\n]*\n?[^\n]*/) || [''])[0];
    // (b) The TABLE has four columns and none of them is about a person.
    const cols = (migration.match(/CREATE TABLE IF NOT EXISTS platform\.resident_app_reach \(([\s\S]*?)\n\);/) || [, ''])[1];
    const colNames = [...cols.matchAll(/^\s{2}([a-z_]+)\s+(?:date|text|integer)\b/gm)].map((m) => m[1]);
    const expected = ['day', 'platform', 'display_mode', 'devices'];
    const extra = colNames.filter((c) => !expected.includes(c));
    const absent = expected.filter((c) => !colNames.includes(c));

    if (!/appReach: \(platform: 'ios' \| 'android' \| 'other', displayMode: 'installed' \| 'browser'\)/.test(call)) {
      fail('The reach call no longer takes exactly two coarse enums. Its signature is the first place a per-resident identifier would appear, and it is deliberately shaped so there is nowhere to put one.');
    } else if (absent.length || extra.length) {
      fail(`platform.resident_app_reach is no longer four columns of counter.${absent.length ? ` Missing: ${absent.join(', ')}.` : ''}${extra.length ? ` Added: ${extra.join(', ')}.` : ''}\n      This is a resident app: whatever this table holds is held about members of the public who had no say in it. Its privacy protection is that there is nothing in it to identify anybody — no account, no device, no session, no address, not even a time of day — so there is nothing to disclose, nothing to erase and nothing to re-identify. A new column is a decision to start keeping records about people, and it must be made deliberately, not by adding a field to a query.`);
    } else if (!/@Post\('app-reach'\)/.test(controller)) {
      fail('The resident app-reach endpoint has gone or been renamed; the app can no longer report and the council goes back to guessing at the size of the only problem a native build would solve.');
    } else if (/@PortalPublic\(\)[^\n]*\n?[^\n]*@Post\('app-reach'\)/.test(controller)) {
      fail('The app-reach endpoint has been made public. It requires a session on purpose: push is a signed-in feature, so requiring one costs nothing, and it stops anyone who can reach the server from moving a council’s own numbers.');
    } else if (!/recordAppReach\(council: string, platform: any, displayMode: any\)/.test(service)) {
      fail('recordAppReach no longer takes just a council and the two enums. It is passed no resident, no session and no request precisely so that it could not record one even by accident.');
    } else if (/RETURNING|SELECT/.test((service.match(/async recordAppReach[\s\S]*?\n  \}/) || [''])[0])) {
      fail('recordAppReach reads from the table as well as writing to it. It must not answer with a running total: an endpoint any signed-in resident can call would then read a council’s own numbers back out.');
    } else {
      pass('Installed-versus-browser is a bare counter: two enums in, four columns of integers, nothing that could identify a resident at any point on the path.');
    }
  }

  // --- 3. Counted once a day, in the browser's own storage -----------------
  // What makes the number close to "residents" rather than "opens", without
  // storing anything that identifies a device. Best-effort by design: it can
  // only over-count (a second browser looks like a second device), never
  // under-count into a false sense of reach.
  if (!/REPORTED_KEY/.test(prompt) || !/getItem\(REPORTED_KEY\) === today/.test(prompt)) {
    fail('The reach report no longer de-duplicates per day, so the count becomes "app opens" and a single enthusiastic resident looks like twenty. The dedupe lives in the browser’s own storage and never leaves the device, which is why it is allowed to exist at all.');
  } else if (!/\.catch\(\(\) => \{ \/\* never surfaced to the resident \*\/ \}\)/.test(prompt)) {
    fail('The reach report no longer swallows its own failure. A resident must never see an error, or wait, for a number the council collects for its own planning.');
  } else {
    pass('The reach report is made at most once per browser per day and never shows the resident anything.');
  }
}

// ---------------------------------------------------------------------------
// The council's brand — one colour, derived, and nothing baked in
// ---------------------------------------------------------------------------
// A council buys LGERP and wants their own colour on it. They receive a
// PREBUILT zip with no Node, no npm and usually no internet, so "change the
// brand" cannot mean "rebuild" — it has to mean "edit brand.json and restart",
// exactly as the API address does. Three things make that true, and all three
// are the kind of thing that looks fine in a diff right up until a council's
// first day:
//
//   1. brand.ts is COPIED into three trees on purpose (the API renders branded
//      notices, the staff app renders the UI, the resident app renders itself,
//      and all three build and package separately). Copying is only safe when
//      something notices drift, and this is that something.
//   2. The staff app's 688 brand-coloured style properties resolve through four
//      constants in ui.ts. The moment one of them goes back to being a hex
//      literal, every one of those 688 sites is baked into the build again and
//      a council's colour stops arriving — with nothing visibly wrong, because
//      the shipped teal still looks right to whoever made the change.
//   3. Any NEW hex literal from the brand family is the same defect at smaller
//      scale: one panel, one heading or one hairline that stays teal on a navy
//      council's screen. Nobody notices those in review; they are only visible
//      side by side with a brand that is not the default.
//
// And the typeface, for a related reason: Inter was loaded from
// fonts.googleapis.com, a request that on an offline council network can never
// succeed. It blocked first paint on a host that will never answer, the
// typeface never actually rendered on a council PC, and every staff page load
// made an outbound Google call that procurement is entitled to ask about.
console.log('\n  Council brand');
{
  const WEB = path.join(ROOT, 'apps/web');
  const WEB_SRC = path.join(WEB, 'src');
  // Comments out first, as in the sections above: this file and the source it
  // reads both EXPLAIN the patterns being hunted, and a guard its own
  // explanation can trip is not a guard.
  // …and both come from db/stripcomments.js: the lexer for JavaScript, and the
  // small separate HTML one, which says at its own definition why an .html file
  // does not go through a JavaScript lexer.
  const strip = code;
  const stripHtml = htmlCode;

  // --- 1. The three copies of brand.ts are byte-identical -------------------
  // brand.ts says so in its own header, and a header is a promise, not a
  // mechanism. Drift here is silent and asymmetric: the staff app would derive
  // one palette and the rate notice a resident receives in the post another,
  // and the first person to find out would be the ratepayer holding both.
  const BRAND_COPIES = [
    'apps/api/src/common/brand.ts',
    'apps/web/src/brand.ts',
    'apps/mobile/src/brand.ts',
  ];
  {
    const bytes = BRAND_COPIES.map((rel) => {
      const file = path.join(ROOT, rel);
      return { rel, buf: fs.existsSync(file) ? fs.readFileSync(file) : null };
    });
    const missing = bytes.filter((b) => b.buf === null).map((b) => b.rel);
    if (missing.length) {
      fail(`These copies of brand.ts are missing:\n      ${missing.join('\n      ')}\n      All three trees need it — the API renders branded rate notices and emails, the staff app renders the UI and the resident app renders itself — and they build and package separately, which is why the file is copied rather than shared.`);
    } else {
      const first = bytes[0];
      const different = bytes.slice(1).filter((b) => !b.buf.equals(first.buf));
      if (different.length) {
        fail(`The copies of brand.ts have drifted apart:\n      ${first.rel} (${first.buf.length} bytes)\n      ${different.map((b) => `${b.rel} (${b.buf.length} bytes) — DIFFERENT`).join('\n      ')}\n      They must be byte-identical. This file is the ONE definition of how a council's single colour becomes nine tokens and of the readability correction that darkens an unusable colour until white text can be read on it. Let the copies diverge and a council gets one palette in the staff app and a different one on the rate notice that arrives in the post — and the numbers in ACCESSIBILITY.md stop being true of whichever copy was not updated. Copy the file you changed over the other two, byte for byte; do not hand-merge them.`);
      } else {
        pass('The three copies of brand.ts are byte-identical, so the staff app, the resident app and the API all derive a council’s colour the same way.');
      }
    }
  }

  // --- 2. BRAND and PURPLE are CSS variables, not hexes ----------------------
  // These four constants are the whole conversion. `S` in ui.ts is a plain
  // object built once when the module is imported, so a JavaScript colour in it
  // is frozen at build time; a `var()` reference is resolved by the browser at
  // paint, against whatever :root currently says.
  const uiRaw = read(path.join(WEB_SRC, 'ui.ts'));
  const ui = strip(uiRaw);
  {
    const decl = (name) => (ui.match(new RegExp(`export const ${name}\\s*=\\s*([^;]+);`)) || [, ''])[1].trim();
    const brand = decl('BRAND'), brandLt = decl('BRAND_LT');
    const purple = decl('PURPLE'), purpleLt = decl('PURPLE_LT');
    if (!/^'var\(--lg-brand[,)]/.test(brand) || !/^'var\(--lg-brand-light[,)]/.test(brandLt)) {
      fail(`ui.ts’s BRAND / BRAND_LT are not CSS variables any more (BRAND = ${brand || 'gone'}, BRAND_LT = ${brandLt || 'gone'}). They must read var(--lg-brand) and var(--lg-brand-light). 688 style properties across ~97 files resolve through these four names, and S is a module-scope object created once at import — so a hex here is the council’s colour compiled into the bundle, and a council has a zip, not a build. The var() is what makes all 688 late-bound at no cost. Keep the shipped teal as the var()’s fallback so the app is still right with no config and no JavaScript.`);
    } else if (purple !== 'BRAND' || purpleLt !== 'BRAND_LT') {
      fail(`PURPLE / PURPLE_LT are no longer aliases of BRAND / BRAND_LT (PURPLE = ${purple}, PURPLE_LT = ${purpleLt}). About forty files still import the older names; they exist so those files keep working and they must stay pointed at the same value, or the product ends up with two brands that agree only by accident.`);
    } else {
      pass('BRAND and PURPLE resolve through var(--lg-brand), so a council’s colour reaches all 688 brand-coloured style properties without a rebuild.');
    }
  }

  // --- 3. No brand-family hex is baked back into the staff app --------------
  // The sweep converted ~414 of these. Every one that comes back is a piece of
  // the interface that silently keeps the SUPPLIER's teal on a council that
  // chose navy — invisible in review, because the default still looks correct.
  //
  // The list is the shipped teal, the eight tokens derived from it, and the
  // hand-picked near-teal tints that predated the derivation.
  const BRAND_FAMILY = [
    '#0b5e56', '#26746c',                                     // the old BRAND / BRAND_LT
    '#0a534c', '#094943', '#27716a',                          // derived hover / active / light
    '#f8fafa', '#eff5f4', '#eaf1f1', '#e2eceb',               // derived wash / tint / chip / edge
    '#f7faf9', '#f2faf9', '#eef5f4', '#f3f8f7',               // the hand-picked tints they replaced
    '#eaf3f1', '#e2e8e7', '#dcece9',
  ];
  //
  // THE EXEMPTIONS, and why each one is genuinely not a branding bug.
  //
  // A `var()` reference is a CSS value and nothing else. It cannot be an SVG
  // presentation ATTRIBUTE (Leaflet writes stroke/fill that way), it cannot be
  // read by colour arithmetic (chipColors, and the "c + '22'" chip fills that
  // slice channels out of the string), and it does not exist in a document this
  // app did not create (the print sheets open their own window). Those three
  // call brandHex() instead, which reads the resolved value back off :root — so
  // they follow the council's colour without being written as one.
  //
  // The rest are colours that are NOT the brand and must not move with it: a
  // status colour means "submitted", a series colour means "this line, not that
  // one", and a named tone in a picker is a name.
  const EXEMPT = {
    'brand.ts': { hexes: BRAND_FAMILY, why: 'the file that DEFINES the default and derives the rest — this is the one place the value belongs' },
    'ui.ts': { hexes: BRAND_FAMILY, why: 'the var() fallbacks and brandHex()’s fallback table: the values the app uses when :root has not been set, which have to be literal by definition' },
    'AssessmentView.tsx': { hexes: ['#0b5e56'], why: 'STATUS_COLOR — an assessment status ("proposed"), sitting beside a red, an amber and a green that mean what they say' },
    'PermitsWorkspace.tsx': { hexes: ['#0b5e56'], why: 'STATUS_COLOR — a permit status ("lodged"), and it is composited as “c + \'18\'”, which needs a real hex' },
    'FinanceWorkspace.tsx': { hexes: ['#0b5e56'], why: 'typeColor — an account type ("equity"), one of five fixed accounting categories' },
    'NotificationsWorkspace.tsx': { hexes: ['#0b5e56'], why: 'TONES — a picker of named tones where the name IS "teal"; recolouring it would make the list lie' },
    'CostAllocationWorkspace.tsx': { hexes: ['#0b5e56', '#2b746a'], why: 'SPLIT_COLORS — a categorical chart palette, where each colour’s job is to be distinguishable from the next' },
    'CustomerDashboard.tsx': { hexes: ['#26746c'], why: 'a donut/series colour, chosen against the other series rather than against the brand' },
    'ServiceRequestsWorkspace.tsx': { hexes: ['#26746c', '#14b8a6'], why: 'a stat/series colour, and STAGE_COLORS — a categorical palette for the request-stage funnel' },
    'WasteWorkspace.tsx': { hexes: ['#26746c'], why: 'a stat/series colour, as above' },
    'VenueWorkspace.tsx': { hexes: ['#26746c', '#0a766c', '#0f766e'], why: 'a stat/series colour, plus the booking STATUS map ("Tentative", "Completed") — composited as “c + \'22\'”, so it needs a real hex, and a status must NOT move with the brand or it stops meaning a status' },
    'ProcurementWorkspace.tsx': { hexes: ['#0f766e'], why: 'the order STATUS map ("Part invoiced", "Invoiced") — composited as “c + \'22\'”, and fixed for the same reason as Venue’s' },
    'AppointmentsWorkspace.tsx': { hexes: ['#0a766c'], why: 'STATUS_COLOR — an appointment status ("Checked in"), one of six fixed stages' },
    'CommunityWorkspace.tsx': { hexes: ['#0f766e', '#0a766c'], why: 'DONUT_COLORS — a categorical chart palette for the consultation donut' },
    'DashKit.tsx': { hexes: ['#14b8a6'], why: 'DASH_CAT — the dashboard’s categorical series palette' },
  };

  /* ---- The general rule: the brand’s own HUE is reserved ------------------
   *
   * The literal list above only ever knew the values that had already shipped,
   * which is exactly why 43 Tailwind-teal literals — `#0f766e`, `#f0fdfa`,
   * `#99f6e4`, `#5eead4`, `#134e4a`, `#0d756c` — sat in nine staff screens
   * without it noticing. They were never in the shipped family; they were a
   * second, self-consistent teal somebody pasted from Tailwind. A list of the
   * colours we already know about cannot catch the colour we do not.
   *
   * The honest general rule is not "no saturated colours" — a status red, a
   * warning amber, a chart series and a success green are all saturated and all
   * correct, and blocking them would make the check something people switch
   * off. It is this:
   *
   *   **A colour sitting in the brand’s own hue neighbourhood is either the
   *   brand — in which case it must be a token — or a semantic colour that is
   *   indistinguishable from the brand, which is a bug of its own.**
   *
   * So the band is reserved and everything outside it is left alone. The band
   * is derived from the shipped default in brand.ts (hue 174°, teal), so if the
   * supplier ever changes the default the reservation moves with it.
   *
   * ±10° is deliberately tight. The product’s success green `#107856` sits at
   * 160° and the emerald tag green `#047857` at 163°, only 11–14° off the
   * brand; a wider band would refuse them, and a check that refuses a genuine
   * semantic colour is a check that gets an exemption written for it rather
   * than a bug fixed. Every one of the 43 offenders lands at 164–176°.
   *
   * The 4% chroma floor is the other half of the same idea: below it a colour
   * is a grey, its hue is numerically unstable (#fbfbfc computes as a 29%-
   * saturated blue in HSL), and no viewer could tell it from any other grey.
   * `#f0fdfa` — the wash that gave the whole cluster away — is only 5.1% chroma
   * and it is caught, so the floor is low enough to matter.
   *
   * rgba() is parsed as well as hex. A brand-coloured drop shadow was a known
   * blind spot (`rgba(11,94,86,.14)` in five files, `rgba(13,90,80,.2)` in
   * KbQuickFavorites): the alpha hides it in review, but it is still the
   * supplier’s teal painted under a card on a maroon council.
   */
  const hueChroma = (r, g, b) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) h = mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
    return { h, c: (d / 255) * 100 };
  };
  const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  const BAND_DEG = 10;   // ±10° around the brand’s hue — see the note above
  const CHROMA_MIN = 4;  // below this a colour is a grey, whatever its hue says
  // The shipped default is READ from brand.ts, not restated here, so the
  // reservation follows the supplier’s own colour instead of a copy of it.
  const brandTs = read(path.join(WEB_SRC, 'brand.ts'));
  const defaultBrand = (brandTs.match(/#[0-9a-fA-F]{6}/) || ['#0b5e56'])[0];
  const BRAND_HUE = hueChroma(parseInt(defaultBrand.slice(1, 3), 16), parseInt(defaultBrand.slice(3, 5), 16), parseInt(defaultBrand.slice(5, 7), 16)).h;

  // Pull every colour a source file writes as a literal, in a normalised form.
  const colorsIn = (src) => {
    const out = [];
    for (const m of src.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
      const x = m[1].toLowerCase();
      out.push({ text: '#' + x, r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4, 6), 16) });
    }
    for (const m of src.matchAll(/#([0-9a-fA-F]{3})\b/g)) {
      const x = m[1].toLowerCase();
      const hx = '#' + x[0] + x[0] + x[1] + x[1] + x[2] + x[2];
      out.push({ text: m[0].toLowerCase(), r: parseInt(hx.slice(1, 3), 16), g: parseInt(hx.slice(3, 5), 16), b: parseInt(hx.slice(5, 7), 16), also: hx });
    }
    for (const m of src.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*[,)]/g)) {
      out.push({ text: m[0].replace(/[,)]$/, ')'), r: +m[1], g: +m[2], b: +m[3] });
    }
    return out;
  };
  // The classifier, as one function, so the proof below runs the SAME code the
  // sweep does rather than a restatement of it that can drift from it.
  const brandBandOffence = (col) => {
    const { h, c } = hueChroma(col.r, col.g, col.b);
    if (c < CHROMA_MIN) return null;
    if (hueGap(h, BRAND_HUE) > BAND_DEG) return null;
    return { hue: Math.round(h), chroma: +c.toFixed(1) };
  };
  {
    const offenders = [];
    for (const f of fs.readdirSync(WEB_SRC).filter((n) => /\.tsx?$/.test(n))) {
      const src = strip(read(path.join(WEB_SRC, f)));
      const allowed = (EXEMPT[f] || { hexes: [] }).hexes;
      // (a) the shipped family, whatever its chroma — these are the tokens
      //     themselves and are never right as a literal outside ui.ts/brand.ts.
      for (const hex of BRAND_FAMILY) {
        if (allowed.includes(hex)) continue;
        const hits = (src.match(new RegExp(hex, 'gi')) || []).length;
        if (hits) offenders.push(`${f}: ${hex} x${hits} — a shipped brand token written as a literal`);
      }
      // (b) anything else in the brand's reserved hue band.
      const seen = new Map();
      for (const col of colorsIn(src)) {
        if (allowed.includes(col.text) || (col.also && allowed.includes(col.also))) continue;
        if (BRAND_FAMILY.includes(col.text) || (col.also && BRAND_FAMILY.includes(col.also))) continue; // already reported by (a)
        const hit = brandBandOffence(col);
        if (!hit) continue;
        const k = col.text;
        if (!seen.has(k)) seen.set(k, { n: 0, ...hit });
        seen.get(k).n++;
      }
      for (const [text, v] of seen) offenders.push(`${f}: ${text} x${v.n} — hue ${v.hue}°, ${v.chroma}% chroma: inside the brand's reserved band (${Math.round(BRAND_HUE)}° ±${BAND_DEG}°)`);
    }
    if (offenders.length) {
      fail(`A colour in the brand’s own hue is written as a literal in the staff app:\n      ${offenders.join('\n      ')}\n      Each one is a piece of the interface that will still be the supplier’s teal on a council that chose navy, and nobody will see it in review because the default looks right. Use the token instead — BRAND / PURPLE, or BRAND_WASH / BRAND_TINT / BRAND_CHIP / BRAND_EDGE from ui.ts, or the var(--lg-brand-*) name directly in a style object. If the value genuinely cannot be a var() — Leaflet writes its colours as SVG attributes, chipColors() and the “c + '22'” chip fills read the channels, and the booking print sheet opens a document with no :root of ours — call brandHex() from ui.ts, which resolves the council’s actual colour at call time. And if it is not the brand at all (a status, a chart series, a named tone), leave it as a hex and add it to EXEMPT above with the reason, so the next person does not have to work it out — but read the reason you are about to write first: a status colour that is the same hue as the brand does not read as a status, and moving it out of the band is usually the better answer than exempting it.`);
    } else {
      pass(`No colour in the brand’s reserved hue band (${Math.round(BRAND_HUE)}° ±${BAND_DEG}°, ≥${CHROMA_MIN}% chroma) is baked into the staff app as a literal; every one resolves through the council’s configured brand.`);
    }
  }

  // --- 3b. The rule above is PROVED, not asserted ---------------------------
  // A check nobody has watched fail is a check nobody knows the shape of. This
  // runs the same classifier over the exact literals the last sweep found and
  // over the semantics that must keep working, so a future edit that widens the
  // band until a real colour is caught, or narrows it until a reintroduction
  // slips through, fails here instead of shipping.
  {
    const asHex = (hex) => ({ text: hex, r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });
    // Every distinct literal of the Tailwind-teal cluster, plus the rgba shadow.
    const MUST_CATCH = ['#0f766e', '#f0fdfa', '#99f6e4', '#5eead4', '#134e4a', '#0d756c', '#0a766c', '#ccfbf1', '#115e59', '#3c726b', '#36756b', '#d9f0eb', '#cfe0dc', '#cfe3df', '#bfe0db', '#c9e8e1', '#cfeae3', '#0f2b28', '#0d9488', '#14b8a6'];
    // Colours the product legitimately uses and must NEVER be refused: the
    // semantic set, the neutral greys, and the greens that sit closest to the
    // band on either side.
    const MUST_PASS = ['#107856', '#047857', '#10b981', '#15875e', '#117937', '#256029', '#a12a1e', '#c82020', '#be382b', '#985b00', '#945f06', '#aa4f09', '#1e5eeb', '#0b6ea8', '#067590', '#6a4bd0', '#5f6672', '#656b74', '#1f2430', '#e6e8ec', '#f0f1f3', '#fbfbfc', '#eef1f3', '#eff5f4', '#e2eceb', '#ffffff', '#fef2f2', '#fff7ed', '#fed7aa'];
    const missed = MUST_CATCH.filter((h) => !brandBandOffence(asHex(h)));
    const wrongly = MUST_PASS.filter((h) => brandBandOffence(asHex(h)));
    const rgbaShadow = brandBandOffence({ text: 'rgba(11,94,86,.14)', r: 11, g: 94, b: 86 });
    if (missed.length || wrongly.length || !rgbaShadow) {
      fail(`The brand-hue reservation no longer holds its own shape.\n      ${missed.length ? `It would now MISS a reintroduction of: ${missed.join(', ')}. Every one of these was a live offender found in the staff app; if the band or the chroma floor has been moved so they pass, the whole class comes back silently.\n      ` : ''}${wrongly.length ? `It would now REFUSE a legitimate colour: ${wrongly.join(', ')}. These are the semantic set and the neutrals — a success green, a status red, a warning amber, an info blue, a grey. Refusing one of them is how a check earns an exemption instead of a fix.\n      ` : ''}${!rgbaShadow ? 'It no longer sees a brand-coloured rgba() drop shadow, which is exactly the blind spot the rgba parsing was added to close.\n      ' : ''}Adjust the band (${BAND_DEG}°) and the chroma floor (${CHROMA_MIN}%) together, and only with both of these lists in front of you.`);
    } else {
      pass(`The brand-hue reservation catches all ${MUST_CATCH.length} literals of the Tailwind-teal cluster (hex and rgba) and refuses none of the ${MUST_PASS.length} legitimate semantic and neutral colours.`);
    }
  }

  /* --- 3b. The grey that is CHECKED is the grey that is DRAWN ---------------
   *
   * brandChecks() validates "grey text on your panel fill" for a council's
   * colour, and it validated a grey the resident app does not render: the check
   * carried #5f6672 (the staff app's MUT) written out as a literal, while
   * apps/mobile/src/theme.ts drew #646b78, lighter, and checked by nothing at
   * all. A gate that measures a value the product does not use is worse than no
   * gate, because it answers convincingly and wrongly — and this one did: an
   * audit of the SHIPPED resident bundle measured the real grey at 4.451:1 on
   * the brand-tinted document rows of the councillor meeting pack, under 1.4.3's
   * 4.5:1, and on every brand-tinted surface in that app rather than only there.
   *
   * Three things are asserted, and the last is the one that matters:
   *   · theme.ts takes the token from brand.ts instead of writing a hex, so the
   *     two cannot drift again;
   *   · brandChecks reads the same constant, and covers brandEdge — the
   *     STRONGEST of the four tints and the only one grey text fails on first,
   *     which the three original mut* checks stopped short of;
   *   · the token's contrast is COMPUTED here, against white, against the app
   *     background, and against the darkest brandEdge a council could possibly
   *     get past the gate (the brand at 12% over white, worst case near #e0e0e0)
   *     — so nobody can lighten it back without this failing, and the claim is
   *     arithmetic rather than a remembered number.
   */
  {
    const MOB_SRC = path.join(ROOT, 'apps/mobile/src');
    const brandSrc = strip(read(path.join(MOB_SRC, 'brand.ts')));
    const themeSrc = strip(read(path.join(MOB_SRC, 'theme.ts')));

    const tokenDecl = (brandSrc.match(/export const MUTED_TEXT\s*=\s*'(#[0-9a-fA-F]{6})'/) || [])[1];
    const themeUses = /textDim:\s*MUTED_TEXT\b/.test(themeSrc)
      && /import\s*\{[^}]*\bMUTED_TEXT\b[^}]*\}\s*from\s*'\.\/brand'/.test(themeSrc);
    const checkUses = /const MUT\s*=\s*parseHex\(MUTED_TEXT\)/.test(brandSrc);
    const hasEdgeCheck = /check\('mutOnEdge'/.test(brandSrc)
      && /tokens\.brandEdge/.test((brandSrc.match(/check\('mutOnEdge'[\s\S]{0,240}/) || [''])[0]);

    /* WCAG 2.x relative luminance and contrast, written out here rather than
       imported from the product, because a test that borrows the product's own
       arithmetic cannot catch the product's own arithmetic being wrong. */
    const chan = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const lum = ([r, g, b]) => 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const overWhite = (c, a) => c.map((v) => 255 * (1 - a) + v * a);
    /* The alpha brandEdge is mixed at, READ FROM THE SOURCE rather than assumed:
       raise it there and this recomputes instead of going quietly stale. */
    const edgeAlpha = Number((brandSrc.match(/brandEdge:\s*tint\(([0-9.]+)\)/) || [, '0.12'])[1]);
    const APP_BG = rgb('#f4f6f6');

    if (!tokenDecl) {
      fail('brand.ts no longer exports MUTED_TEXT. It is the one definition of the grey every caption, sub-line and file size in this product is painted in, and it lives in brand.ts precisely so the readability gate and the themes read the SAME value. Put it back, and point theme.ts at it.');
    } else if (!themeUses) {
      fail('apps/mobile/src/theme.ts no longer takes textDim from brand.ts’s MUTED_TEXT. It used to carry its own literal, #646b78, while the gate checked #5f6672 — so the colour that was validated and the colour a resident actually saw were two different colours, for as long as anybody had been asking. A hex here is that defect returning; import the token.');
    } else if (!checkUses) {
      fail('brandChecks() no longer reads MUTED_TEXT and has gone back to a literal grey. That literal is exactly what made every mut* check report on a colour the resident app never drew. The gate must measure the token the product renders.');
    } else if (!hasEdgeCheck) {
      fail('brandChecks() no longer checks grey text on brandEdge. brandEdge is the STRONGEST of the four brand tints and therefore the one small text fails on first, and it is a real text surface rather than a hairline: the meeting-pack document rows, the governance panels, the sign-in help box and the Bootstrap contact rows all sit on it. Checking only wash, tint and chip is checking the three fills that were never going to fail.');
    } else {
      const MUT = rgb(tokenDecl);
      /* The worst brandEdge any admissible brand can produce. The luminance gate
         bounds a brand from above, not from below, so the darkest fill that can
         ever reach the screen is black at the edge alpha over white. Measuring
         the supplier's own teal would prove nothing about the council that picks
         a navy, and a navy is the commoner choice. */
      const worstEdge = overWhite([0, 0, 0], edgeAlpha);
      const onWhite = ratio(MUT, [255, 255, 255]);
      const onAppBg = ratio(MUT, APP_BG);
      const onWorstEdge = ratio(MUT, worstEdge);
      const r2 = (n) => Math.round(n * 100) / 100;
      if (onWhite < 4.5 || onAppBg < 4.5 || onWorstEdge < 4.5) {
        fail(`The muted-text token ${tokenDecl} does not clear 4.5:1 on every surface it is painted on: white ${r2(onWhite)}:1, the app background #f4f6f6 ${r2(onAppBg)}:1, the darkest admissible brandEdge (brand at ${edgeAlpha * 100}% over white) ${r2(onWorstEdge)}:1. Small text needs 4.5:1 under WCAG 1.4.3, and the brand-tinted fill is the surface that binds: it is where the previous token measured 4.451:1 in the shipped resident bundle. Darken the token in brand.ts rather than exempting a surface.`);
      } else {
        pass(`The muted-text token ${tokenDecl} is one value shared by the themes and the readability gate, and it clears 4.5:1 on white (${r2(onWhite)}), on the app background (${r2(onAppBg)}) and on the darkest brandEdge any admissible brand can produce (${r2(onWorstEdge)}).`);
      }
    }
  }

  // --- 4. The brand arrives at runtime, and lands before anything paints ----
  {
    const indexHtml = read(path.join(WEB, 'index.html'));
    const indexCss = stripHtml(indexHtml);
    // Comments out of serve.cjs too — it EXPLAINS brand.json at length, and a
    // check that a long comment can satisfy is a check that passes on a server
    // which only talks about reading the file.
    const serve = strip(read(path.join(WEB, 'serve.cjs')));
    const mainTsx = strip(read(path.join(WEB_SRC, 'main.tsx')));
    const branding = strip(read(path.join(WEB_SRC, 'branding.tsx')));
    const TOKENS = ['--lg-brand', '--lg-brand-on', '--lg-brand-hover', '--lg-brand-active',
      '--lg-brand-light', '--lg-brand-wash', '--lg-brand-tint', '--lg-brand-chip', '--lg-brand-edge'];
    const rootBlock = (indexCss.match(/:root\s*\{([^}]*)\}/) || [, ''])[1];
    const missingDefaults = TOKENS.filter((t) => !new RegExp(`${t}\\s*:`).test(rootBlock));
    if (missingDefaults.length) {
      fail(`index.html’s :root block no longer declares ${missingDefaults.join(', ')}. That block is the FLOOR: every var(--lg-brand-*) in the app falls back to it when there is no brand.json, no JavaScript, or a plain vite dev. A missing token there is a style property the browser simply drops, so the affected text or fill is painted with no colour at all rather than with the default.`);
    } else if (!/applyBranding\(\)/.test(mainTsx) || mainTsx.indexOf('applyBranding()') > mainTsx.indexOf('createRoot')) {
      fail('main.tsx no longer calls applyBranding() BEFORE createRoot().render(). The ordering is the whole reason there is no flash of the supplier’s teal: <body> is one empty <div id="root">, so nothing brand-coloured exists until React renders — and if the tokens are written after that, a council watches their app repaint on every load.');
    } else if (!/brandCssVars/.test(branding) || !/deriveBrand/.test(branding)) {
      fail('branding.tsx no longer derives the council’s tokens through brand.ts (deriveBrand / brandCssVars). Deriving them anywhere else means a second definition of the palette, and the readability correction — which darkens a colour white text could not be read on — would apply in one place and not the other.');
    } else if (!/['"]brand\.json['"]/.test(serve) || !/brandColour\s*=/.test(serve)) {
      fail('serve.cjs no longer reads brand.json into the runtime config. That file is the OFFLINE knob a council has: they were sold a prebuilt zip, so a colour they cannot change without a toolchain is a colour they cannot change — and it is what brands the apps on every morning the API window has not finished starting.');
    } else {
      pass('A council’s colour arrives at run time and is on :root before the first brand-coloured pixel is laid out.');
    }
  }

  /* --- 4b. ONE SOURCE OF TRUTH, and the file is the fallback ----------------
   *
   * THE DEFECT THIS EXISTS TO STOP COMING BACK.
   *
   * There were two independent sources of truth for one council's brand. The
   * static servers read `brand.json` from the folder beside them; the API read
   * `platform.council.settings->'brand'` from the database. Nothing joined them.
   * So a council who edited brand.json got a branded staff app and a branded
   * resident app — and rate notices, s10.7 certificates, receipts and every
   * automated email still in the SUPPLIER'S TEAL. Silently. The first person to
   * find out would have been the ratepayer holding the notice.
   *
   * The regression is easy and invisible: somebody simplifies a serve.cjs back
   * to "just read the file", or edits one of the two copies of brand-source.cjs
   * and not the other, and everything still LOOKS right because the default
   * matches. So four things are asserted:
   *
   *   1. Both servers actually consult the API — they require brand-source.cjs
   *      and they start it.
   *   2. Neither one BLOCKS on it: `start()` must be called from inside the
   *      listen callback, not before it. The API takes several seconds longer to
   *      boot than these servers do (start-windows.ps1 waits up to sixty for it),
   *      and a resident app whose port is not open in that window reads as a
   *      broken product.
   *   3. The two copies of brand-source.cjs are byte-identical, for the same
   *      reason the three copies of brand.ts are: copying is only safe when
   *      something notices drift.
   *   4. The precedence is written down in exactly ONE place — brand-source.cjs
   *      — and neither serve.cjs re-implements a ranking of its own.
   */
  {
    const MOBILE = path.join(ROOT, 'apps/mobile');
    const SOURCE_COPIES = ['apps/web/brand-source.cjs', 'apps/mobile/brand-source.cjs'];
    const bytes = SOURCE_COPIES.map((rel) => {
      const file = path.join(ROOT, rel);
      return { rel, buf: fs.existsSync(file) ? fs.readFileSync(file) : null };
    });
    const missing = bytes.filter((b) => b.buf === null).map((b) => b.rel);
    const servers = [
      { label: 'the staff website', file: path.join(WEB, 'serve.cjs') },
      { label: 'the resident app', file: path.join(MOBILE, 'serve.cjs') },
    ].map((s) => ({ ...s, src: strip(read(s.file)) }));

    const notAsking = servers.filter((s) => !/require\(['"]\.\/brand-source\.cjs['"]\)/.test(s.src)
      || !/createBrandSource\s*\(/.test(s.src) || !/brandSource\.start\s*\(\s*\)/.test(s.src));
    // `start()` must appear AFTER `server.listen(` in the file — that is the
    // crude form of "inside the listen callback", and it is the property that
    // matters: nothing about the brand may delay the port opening.
    const blocking = servers.filter((s) => {
      const listen = s.src.indexOf('server.listen(');
      const start = s.src.indexOf('brandSource.start()');
      return listen === -1 || start === -1 || start < listen;
    });

    if (missing.length) {
      fail(`These copies of brand-source.cjs are missing:\n      ${missing.join('\n      ')}\n      Both static servers need it: it is the one place the brand's precedence is written down — the API first, then brand.json, then the built-in default — and it is what stops the product having two independent sources of truth for one council's colour again.`);
    } else if (!bytes[0].buf.equals(bytes[1].buf)) {
      fail(`The two copies of brand-source.cjs have drifted apart:\n      ${bytes[0].rel} (${bytes[0].buf.length} bytes)\n      ${bytes[1].rel} (${bytes[1].buf.length} bytes) — DIFFERENT\n      They must be byte-identical, for the same reason the three copies of brand.ts must: this file decides which source of the brand wins, and a staff app that ranks them one way while the resident app ranks them another is a council with two brands. Copy the one you changed over the other, byte for byte.`);
    } else if (notAsking.length) {
      fail(`The brand is no longer taken from the server by ${notAsking.map((s) => s.label).join(' and ')} (serve.cjs needs require('./brand-source.cjs'), createBrandSource and brandSource.start()).\n      That is the defect this check exists to stop: before it, the static servers read brand.json and the API read the database, nothing joined them, and a council who set their colour in the file got branded apps and rate notices, certificates and emails still in the supplier's teal — silently, until something came off a printer. The database is the source of truth because it is the only one a screen can write; the file is the fallback for when the API cannot be reached.`);
    } else if (blocking.length) {
      fail(`brandSource.start() is called before server.listen() by ${blocking.map((s) => s.label).join(' and ')}, so the brand fetch can delay the port opening.\n      It must be started from inside the listen callback. The API is the slowest thing in this product to start — start-windows.ps1 polls /health for up to sixty seconds precisely because these servers are up long before it — and a resident app that is not listening during that window reads as a broken product, while one showing the previous colour for six seconds does not.`);
    } else {
      pass('Both static servers take the brand from the server first and brand.json only as a fallback, from one shared copy of the rule, without blocking start-up.');
    }

    /* The rule itself, driven rather than described.
     *
     * `rankBrand` is exported from brand-source.cjs precisely so this can happen:
     * it is pure, so the four cases that decide whether a council ends up with
     * two brands can be asserted here with no network, no server and no timing.
     * Three of the four are traps somebody WILL fall into while simplifying:
     *
     *   • The API always answers with a colour, because a rate notice has to
     *     print in something. Treat that as an override and every council who
     *     had used brand.json is silently un-branded the day they upgrade.
     *   • The API answers "Council" for a council that has not named itself.
     *     That is a placeholder, not a name.
     *   • Ranking whole objects instead of keys blanks a brand.json logo file the
     *     moment the database has an opinion about the colour.
     */
    let rank = null;
    try { ({ rankBrand: rank } = require(path.join(ROOT, 'apps/web/brand-source.cjs'))); } catch { rank = null; }
    if (typeof rank !== 'function') {
      fail('brand-source.cjs no longer exports rankBrand. It is exported so the precedence can be ASSERTED rather than only described — see the four cases below this line in db/residentmoduletest.js.');
    } else {
      const FILE = { colour: '#5b2333', councilName: 'Fileton Shire Council', shortName: 'Fileton', logo: 'crest.png' };
      const BASE = 'http://127.0.0.1:3000';
      const cases = [
        ['the API has never answered, so brand.json brands the app',
          rank(null, FILE, BASE), { colour: '#5b2333', councilName: 'Fileton Shire Council', logo: 'crest.png' }],
        ['a council that has set NO colour does not override brand.json with the shipped teal',
          rank({ colour: '#0b5e56', set: false, councilName: 'Council' }, FILE, BASE),
          { colour: '#5b2333', councilName: 'Fileton Shire Council' }],
        ['a colour the council actually chose beats brand.json',
          rank({ colour: '#003b5c', set: true, councilName: 'Riverina Shire Council', shortName: 'Riverina', logoUrl: '/api/brand/logo?v=2' }, FILE, BASE),
          { colour: '#003b5c', councilName: 'Riverina Shire Council', shortName: 'Riverina', logo: BASE + '/api/brand/logo?v=2' }],
        ['a database brand with no uploaded logo leaves brand.json’s logo file alone',
          rank({ colour: '#003b5c', set: true, councilName: 'Riverina Shire Council', logoUrl: null }, FILE, BASE),
          { colour: '#003b5c', logo: 'crest.png' }],
        ['nothing anywhere is the product default, and says so',
          rank(null, {}, BASE), { colour: null, councilName: null, logo: null }],
      ];
      const bad = cases.filter(([, got, want]) =>
        Object.entries(want).some(([k, v]) => got[k] !== v));
      if (bad.length) {
        fail('The brand precedence in brand-source.cjs is wrong:\n      '
          + bad.map(([label, got, want]) => `${label}\n        wanted ${JSON.stringify(want)}\n        got    ${JSON.stringify({ colour: got.colour, councilName: got.councilName, shortName: got.shortName, logo: got.logo })}`).join('\n      ')
          + '\n      The order is: the server first (it is the only source a screen can write, and the only one the rate notices also read), then brand.json, then the built-in default — applied KEY BY KEY so an unset key falls through instead of blanking a lower source.');
      } else if (rank({ colour: '#003b5c', set: true }, FILE, BASE).from.colour !== 'api'
        || rank(null, FILE, BASE).from.colour !== 'file'
        || rank(null, {}, BASE).from.colour !== 'default') {
        fail('brand-source.cjs no longer reports WHICH source won each part of the brand (`from`). The startup banner is built from it, and it is the only answer a council gets to “I edited brand.json and nothing changed” — which is the support call this feature exists to prevent, not to generate.');
      } else {
        pass('The precedence itself holds: an unset brand does not override brand.json, a chosen one does, and neither blanks what the other knows.');
      }
    }
  }

  // --- 5. The typeface is served from this build, not from Google -----------
  {
    // NOT comment-stripped, deliberately, and this is the one check in this file
    // that reads a raw source. vite keeps HTML comments in the built page, so a
    // council security scan greps a shipped dist/index.html that still contains
    // whatever this file says — which means the honest assertion is that the host
    // does not appear here AT ALL, not even in a note explaining its absence.
    const markup = read(path.join(WEB, 'index.html'));
    const serve = read(path.join(WEB, 'serve.cjs'));
    const cspBlock = code(serve);
    const fontFiles = ['inter-latin.woff2', 'inter-latin-ext.woff2', 'Inter-OFL.txt']
      .filter((f) => !fs.existsSync(path.join(WEB, 'public/fonts', f)));
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(markup)) {
      fail('index.html reaches out to Google Fonts again. On the offline council network this product is installed on, that request can never succeed: it stalls first paint on a DNS/TCP attempt to a host that will never answer, the typeface it is fetching never renders anyway, and every staff page load makes an outbound Google request that a NSW council’s procurement will ask about. Inter is vendored in apps/web/public/fonts — serve it from there.');
    } else if (fontFiles.length) {
      fail(`The vendored typeface is incomplete — missing ${fontFiles.join(', ')} from apps/web/public/fonts. All three matter: the two woff2 files ARE the typeface on an offline install, and Inter-OFL.txt is the SIL Open Font Licence, which permits redistribution only while it travels with the font.`);
    } else if (!/@font-face/.test(markup) || !/\/fonts\/inter-latin\.woff2/.test(markup)) {
      fail('index.html declares no @font-face for the vendored Inter. Without it the files in public/fonts are dead weight in the zip and every council PC falls back to the system stack — which works, but is not the typeface the type scale and the dense register tables were measured against.');
    } else if (/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(cspBlock)) {
      fail('serve.cjs’s Content-Security-Policy still allows fonts.googleapis.com / fonts.gstatic.com. Nothing loads from them any more, so the allowance is not merely unused — it is a door left open onto two origins this product no longer talks to, in the one header a council’s security review reads line by line.');
    } else {
      pass('Inter is served from this build, so an offline council PC renders it and no staff page load reaches Google.');
    }
  }
}

// ---------------------------------------------------------------------------
// THE START-UP BOOTSTRAP, and the named failure it exists to produce.
// ---------------------------------------------------------------------------
// NATIVE-RELEASE.md's "The address in the binary" sets out three defences
// against a store build whose baked API hostname has gone stale. The first is
// enforced by the manifest validator (a name, never an address). The other two
// are app-side and are checked here, because they only matter on the day
// something has already gone wrong, which is the day nobody is running tests.
//
// The overriding constraint is that NONE of it may reach the exported PWA. The
// web build resolves its API address from the page it was served by and has no
// baked address that can go stale; a start-up round trip and a failure screen
// there would be a cost every council pays for a problem only a store binary
// has. Metro's platform extensions are what keep it out, so the `.web` variants
// existing — and being pass-throughs — is itself the check.
console.log('\n  The store build’s start-up bootstrap');
{
  const MOBILE_SRC = path.join(ROOT, 'apps/mobile/src');
  const boot = read(path.join(MOBILE_SRC, 'startup/runBootstrap.ts'));
  const bootWeb = read(path.join(MOBILE_SRC, 'startup/runBootstrap.web.ts'));
  const screen = read(path.join(MOBILE_SRC, 'startup/Bootstrap.tsx'));
  const screenWeb = read(path.join(MOBILE_SRC, 'startup/Bootstrap.web.tsx'));
  const appTsx = read(path.join(ROOT, 'apps/mobile/App.tsx'));
  const config = read(path.join(MOBILE_SRC, 'config.ts'));
  const client = read(path.join(MOBILE_SRC, 'api/client.ts'));

  if (!/from '\.\/src\/startup\/Bootstrap'/.test(appTsx) || !/<Bootstrap>/.test(appTsx)) {
    fail('App.tsx no longer wraps the app in <Bootstrap>. The API address has to be settled before ANYTHING makes a request, and the first thing that makes one is the sign-in screen — which is the first thing a resident of a moved council would see fail.');
  } else if (!/<Bootstrap>[\s\S]*<AuthProvider>/.test(appTsx)) {
    fail('<Bootstrap> no longer wraps <AuthProvider>. Inside the auth gate is too late: the sign-in request is itself the first thing that needs the address.');
  } else {
    pass('The app’s start-up path resolves the council’s API address before anything asks for it.');
  }

  // The three facts the failure screen exists to state.
  const namesCouncil = /Can’t reach \{council\}|Can't reach \{council\}/.test(screen);
  const namesAddress = /state\.tried\.map/.test(screen) && /Address tried/.test(screen);
  const namesContact = /support\.phone/.test(screen) && /support\.email/.test(screen) && /tel:/.test(screen);
  const offersRetry = /Try again/.test(screen) && /onRetry/.test(screen);
  if (!namesCouncil || !namesAddress || !namesContact || !offersRetry) {
    fail(`The named-failure screen has lost one of the four things it exists for — council name: ${namesCouncil}, address tried: ${namesAddress}, who to ring: ${namesContact}, try again: ${offersRetry}. A spinner is indistinguishable from a slow network, tells the resident nothing they can act on, and gives a council’s help desk nothing to work from.`);
  } else {
    pass('An app that cannot reach its council names the council, the address it tried and who to ring — and offers to try again.');
  }

  // Degrading. A bootstrap that fails must cost nothing.
  if (!/result = null;/.test(screen)) {
    fail('Bootstrap.tsx no longer swallows a failure of the bootstrap itself. It is an EXTRA: if it throws, the app must open on the baked address, which is what it would have used before any of this existed.');
  } else if (!/push\(baked, 'baked'\)/.test(boot)) {
    fail('bootstrap.ts no longer falls back to the baked address. A bootstrap document that does not answer must be a non-event, not a dead app.');
  } else if (!/documentTimeoutMs \?\? 4_000/.test(boot) || !/probeTimeoutMs \?\? 6_000/.test(boot)) {
    fail('bootstrap.ts has lost one of its deadlines. Every network call at start-up needs a ceiling, or a slow network becomes exactly the spinner this whole mechanism exists to avoid.');
  } else {
    pass('A missing, slow or broken bootstrap document degrades to the baked address rather than blocking start-up.');
  }

  // No downgrade. The document is fetched over the network and can re-point the app.
  if (!/isAcceptableApiUrl/.test(boot) || !/u\.protocol === 'http:' && b\.protocol === 'https:'/.test(boot)) {
    fail('bootstrap.ts no longer refuses to follow a bootstrap document from https down to http. That document can re-point the app at a different server; if it could also downgrade the scheme, anybody who could rewrite it could read every resident’s session.');
  } else {
    pass('A store build can only ever be moved to another https address, never downgraded to http.');
  }

  // The address has to be re-readable at run time for any of this to work.
  if (!/export function apiBase\(\)/.test(config) || !/export function setApiUrl\(/.test(config)) {
    fail('config.ts no longer exposes apiBase()/setApiUrl(). API_URL is fixed when the module is first evaluated, so without these the bootstrap can resolve a new address and nothing would use it.');
  } else if (/\$\{API_URL\}/.test(client)) {
    fail('api/client.ts is back to interpolating API_URL directly, so requests would not follow an address the bootstrap resolved.');
  } else {
    pass('Everything that talks to the API reads the resolved address rather than the one baked at build time.');
  }

  // …and none of it in the PWA.
  const webIsPassthrough = /return <>\{children\}<\/>;/.test(screenWeb) && !/fetch\(/.test(screenWeb);
  const webBootIsInert = /phase: 'ready'/.test(bootWeb) && !/fetch\(/.test(bootWeb);
  if (!webIsPassthrough || !webBootIsInert) {
    fail('The `.web` variants of the start-up bootstrap are no longer inert. The exported PWA must not carry a start-up network round trip, a cached address or a failure screen for a problem it does not have — it resolves its API address from the page it was served by.');
  } else {
    pass('The exported PWA carries none of it: Metro resolves the inert `.web` variants, and the web build keeps resolving its address from the page host.');
  }

  const distBundle = (() => {
    const dir = path.join(ROOT, 'apps/mobile/dist/_expo/static/js/web');
    try { return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'); }
    catch { return ''; }
  })();
  if (distBundle) {
    // `expo-notifications` and `getDevicePushTokenAsync` join the list for the
    // same reason the other three are on it. The package declares only `ios` and
    // `android`, so a web bundle that carries it carries a module whose first
    // call throws — and it gets there the same way: one platform-specific file
    // stopping being resolved as `.web`.
    //
    // "Open Settings, find this app" is the same test applied to WORDS rather
    // than to code. It is the store build's `denied` sentence from
    // util/pushCopy.ts, and it is on this list because the notification card is
    // now drawn on both platforms: the card is shared, the sentences are not,
    // and the only thing keeping the native ones out of the bundle every council
    // serves is Metro resolving pushCopy.web.ts. Telling a resident in a browser
    // to open their device settings would be wrong, and this is what measures
    // that the split still holds in the shipped artefact.
    const leaked = ['lgerp.api.resolved', 'lgerp.push.installation', 'Address tried', 'expo-notifications', 'getDevicePushTokenAsync', 'Open Settings, find this app']
      .filter((s2) => distBundle.includes(s2));
    if (leaked.length) {
      fail(`The exported PWA bundle contains native-only start-up code (${leaked.join(', ')}). A platform-specific file has stopped being resolved as `+"`.web`"+`, and every council is now shipping a bootstrap for a problem the web build does not have.`);
    } else {
      pass('…and the shipped bundle proves it — none of the native start-up strings are in apps/mobile/dist.');
    }
  }
}

// ---------------------------------------------------------------------------
// THE DEVICE TOKEN SOURCE: something has to REGISTER it.
// ---------------------------------------------------------------------------
// util/nativePush.ts is written entirely against a three-method
// `NativeNotificationModule` that a store build installs at start-up with
// `setNativeNotificationModule()`. For a long time nothing in the repository
// called that function. Every line below it was correct, tested by eye, and
// dead: `hasNativeNotificationModule()` was permanently false, every function
// returned `unsupported`, and the single feature that justifies cutting one app
// per council could not start. It survived because it looked finished.
//
// That is the defect these checks exist for, and the first of them is blunt on
// purpose: SOMETHING MUST CALL IT. The rest keep the two ways of fixing it
// wrongly out: importing `expo-notifications` where the web build can see it,
// and registering an adapter that pretends to work when the native module is
// not in the running binary.
console.log('\n  The store build’s push adapter is actually installed');
{
  const MOBILE = path.join(ROOT, 'apps/mobile');
  const MOBILE_SRC = path.join(MOBILE, 'src');
  // The one shared stripper (db/stripcomments.js). The copy that used to sit here
  // could not see past the documented object type that DECLARES the adapter
  // contract in util/nativePush.ts, so 19 lines of the interface these checks are
  // about — getDeviceToken and its transport and environment fields among them —
  // were not being read at all.
  const strip = code;
  const appTsx = strip(read(path.join(MOBILE, 'App.tsx')));
  const adapter = strip(read(path.join(MOBILE_SRC, 'startup/nativeNotifications.ts')));
  const adapterWebRaw = read(path.join(MOBILE_SRC, 'startup/nativeNotifications.web.ts'));
  const adapterWeb = strip(adapterWebRaw);
  const native = strip(read(path.join(MOBILE_SRC, 'util/nativePush.ts')));
  const nativeWeb = strip(read(path.join(MOBILE_SRC, 'util/nativePush.web.ts')));

  /* --- 1. The seam is wired at both ends ---------------------------------- */
  // Every resident-app source, so "is it called ANYWHERE" is answered by the
  // tree and not by a file this check happens to know the name of.
  const srcFiles = (function walk(dir) {
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
    return out;
  })(MOBILE_SRC).concat([path.join(MOBILE, 'App.tsx'), path.join(MOBILE, 'index.ts')]);

  const callers = srcFiles.filter((f) => {
    // The declarations themselves are not callers.
    if (/util[\\/]nativePush(\.web)?\.ts$/.test(f)) return false;
    let code = '';
    try { code = strip(fs.readFileSync(f, 'utf8')); } catch { return false; }
    return /setNativeNotificationModule\s*\(/.test(code);
  }).map((f) => path.relative(ROOT, f));

  if (!callers.length) {
    fail('Nothing in the resident app calls setNativeNotificationModule(). That is the exact state this feature spent months in: util/nativePush.ts is a complete, careful implementation of Apple and Google push that is written against an adapter NOBODY REGISTERS, so hasNativeNotificationModule() is permanently false, every function returns `unsupported`, and the one thing a per-council store build exists to do cannot start. It reads as finished, which is why it needs a check rather than a reviewer.');
  } else if (!/installNativeNotifications\s*\(\s*\)/.test(appTsx) || !/startup\/nativeNotifications'/.test(appTsx)) {
    fail(`setNativeNotificationModule is called from ${callers.join(', ')}, but App.tsx does not call installNativeNotifications() at start-up. A registration that happens on some screen is a registration that has not happened when the settings screen asks whether push is available.`);
  } else {
    pass(`The device-token adapter is registered at start-up: App.tsx calls installNativeNotifications(), which calls setNativeNotificationModule (${callers.join(', ')}).`);
  }

  /* --- 2. …and nothing native reaches the web build ----------------------- */
  // The mechanism is Metro's platform extension, not a Platform.OS test, and
  // the difference is the whole point: `Platform.OS` is decided at RUN time and
  // an import is resolved at BUILD time, so a runtime guard would still compile
  // expo-notifications into the PWA. The `.web.ts` sibling existing, and
  // importing nothing, is what keeps it out.
  const webImportsNothing = !/^\s*import\s/m.test(adapterWeb) && !/require\s*\(/.test(adapterWeb);
  const webIsNoop = /export function installNativeNotifications\s*\(\s*\)/.test(adapterWeb);
  const nativeImportsIt = /from 'expo-notifications'|require\('expo-notifications'\)/.test(adapter);
  const onlyPlace = srcFiles.filter((f) => {
    let code = '';
    try { code = strip(fs.readFileSync(f, 'utf8')); } catch { return false; }
    return /expo-notifications/.test(code);
  }).map((f) => path.relative(ROOT, f));
  if (!adapterWebRaw) {
    fail('apps/mobile/src/startup/nativeNotifications.web.ts is gone. Without it Metro resolves the NATIVE file for `expo export --platform web` and the exported PWA carries expo-notifications, a package that declares only ios and android, so the first call into it throws in a browser rather than degrading.');
  } else if (!webImportsNothing || !webIsNoop) {
    fail(`The web variant of the notification start-up is no longer inert (imports nothing: ${webImportsNothing}, exports a no-op installNativeNotifications: ${webIsNoop}). It is the only thing standing between the PWA and a native module it cannot run.`);
  } else if (!nativeImportsIt) {
    fail('apps/mobile/src/startup/nativeNotifications.ts no longer imports expo-notifications, so whatever it registers cannot produce a device token. An adapter that resolves to nothing is worse than no adapter: hasNativeNotificationModule() says yes and the resident gets a switch that does nothing.');
  } else if (onlyPlace.length !== 1 || !/startup[\\/]nativeNotifications\.ts$/.test(onlyPlace[0])) {
    fail(`expo-notifications is imported from ${onlyPlace.length} file(s): ${onlyPlace.join(', ')}. It must be exactly one, startup/nativeNotifications.ts, because that is the only file with a \`.web.ts\` sibling keeping it out of the exported PWA. Any other importer compiles it into the bundle every council serves.`);
  } else {
    pass('expo-notifications is imported from exactly one file, and that file has an inert `.web.ts` sibling, so the PWA carries none of it.');
  }

  /* --- 3. The adapter implements the contract, not something near it ------ */
  // The three method names are read out of the type declaration rather than
  // written here, so the check cannot drift from the interface it is checking.
  const declared = [...(native.match(/^\s{2}(\w+)\s*\(\)\s*:\s*Promise/gm) || [])]
    .map((m) => m.trim().split('(')[0]);
  const missing = declared.filter((m) => !new RegExp(`(async\\s+)?${m}\\s*\\(`).test(adapter));
  if (declared.length !== 3) {
    fail(`Could not read the three methods of NativeNotificationModule out of util/nativePush.ts (found ${declared.length}: ${declared.join(', ') || 'none'}). Has the type's shape changed?`);
  } else if (missing.length) {
    fail(`The adapter in startup/nativeNotifications.ts does not implement ${missing.join(', ')}. util/nativePush.ts calls all three, and a missing one is a TypeError at the moment a resident taps the switch.`);
  } else {
    pass(`The adapter implements all three methods the interface declares (${declared.join(', ')}).`);
  }

  /* --- 4. Which of Apple's two services the token belongs to -------------- */
  // A sandbox token sent to Apple's production service comes back
  // BadDeviceToken, which is byte-for-byte what Apple returns for a handset
  // that has uninstalled the app, so the council's server prunes a live
  // registration and the resident silently stops hearing from them. The field
  // is only worth having if it is filled in, and it can only be filled in
  // honestly from the `aps-environment` the binary was built with, which is
  // what councils/resolve.cjs bakes into extra.pushEnvironment.
  const setsEnvironment = /environment:\s*\w+\(\)/.test(adapter) || /environment:\s*apnsEnvironment\(\)/.test(adapter);
  const readsBaked = /pushEnvironment/.test(adapter);
  const bothValues = /'sandbox'/.test(adapter) && /'production'/.test(adapter);
  const apnsOnly = /Platform\.OS !== 'ios'/.test(adapter) || /Platform\.OS === 'ios'/.test(adapter);
  if (!setsEnvironment || !bothValues) {
    fail(`The adapter no longer reports which of Apple's two push services its token came from (sets environment: ${setsEnvironment}, knows both values: ${bothValues}). Without it every sandbox token is sent to the production service, fails as BadDeviceToken, and is indistinguishable from an uninstall, so the registration is pruned and the resident hears nothing, with no error anybody sees.`);
  } else if (!readsBaked) {
    fail('The adapter no longer reads the baked extra.pushEnvironment. That value is the same one councils/resolve.cjs hands the expo-notifications config plugin, which is what writes the aps-environment entitlement. It is the only honest source, because JavaScript cannot read an entitlement at run time. Guessing from __DEV__ alone is wrong for every TestFlight build.');
  } else if (!apnsOnly) {
    fail('The adapter sets an environment without checking the platform. Firebase has one service and no environment; sending "sandbox" on an Android registration is a field the server has to ignore and a reader has to explain.');
  } else {
    pass('An APNs registration says which of Apple’s two services issued its token, taken from the aps-environment the binary was built with.');
  }

  /* --- 5. Honesty when the native module is not in the binary ------------- */
  // Being in package.json means the JavaScript resolves. It does not mean the
  // native module is compiled into the runtime. Expo Go and any development
  // client cut before this landed resolve the import and throw on first call.
  // nativePush.ts turns a throw into `unsupported`, which the settings screen
  // states; an adapter that caught its own errors would hand back a plausible
  // answer instead and the resident would get a switch that silently fails.
  const swallows = /catch\s*\{/.test(adapter) || /\.catch\s*\(/.test(adapter);
  const reportsUnsupported = /getPermission\(\);\s*\}\s*catch\s*\{\s*return \{ state: 'unsupported' \}/.test(native);
  const webAlwaysUnsupported = (nativeWeb.match(/state: 'unsupported'/g) || []).length >= 4
    && /hasNativeNotificationModule\(\): boolean \{ return false; \}/.test(nativeWeb);
  if (swallows) {
    fail('The adapter in startup/nativeNotifications.ts catches its own errors. "This runtime has no native notifications module" would then arrive at nativePush.ts as a normal answer, hasNativeNotificationModule() would stay true, and the settings screen would offer a switch that does nothing, which is the exact dishonesty the whole registered-module design exists to avoid. Let it throw; nativePush.ts already turns that into `unsupported`.');
  } else if (!reportsUnsupported) {
    fail('util/nativePush.ts no longer turns a throwing getPermission() into `unsupported`. That is the one path a runtime without the native module takes, and without it the failure surfaces as a crash or as a switch that fails silently.');
  } else if (!webAlwaysUnsupported) {
    fail('util/nativePush.web.ts no longer answers `unsupported` for everything. There is no such thing as an APNs or FCM device token in a browser, and the web build must say so rather than inheriting anything from the native file.');
  } else {
    pass('A runtime without the native module reports `unsupported` rather than offering a switch that would silently fail.');
  }
}

// ---------------------------------------------------------------------------
// THE ENVIRONMENT BAND: "this is not the real council app".
// ---------------------------------------------------------------------------
// A test environment is a RESTORED COPY of production, so a resident handed a
// test address signs in and sees their own real rates balance and their own real
// requests. Nothing looks wrong. Then they report a pothole into a database that
// is thrown away at the next refresh and wait for a council that never heard
// from them. The staff app has had a permanent, uncloseable band for this since
// migration 0237; the resident app is where the person who cannot check a server
// setting is standing.
//
// EVERY CHECK BELOW READS THE SOURCE WITH ITS COMMENTS REMOVED. The header of
// EnvironmentBanner.tsx explains, in prose, that there is no close control and
// that the words are written out by hand, so a check reading the file as
// written would find its own subject described in a comment and pass for ever.
// db/environmenttest.js records the same lesson against the staff chip. That is
// also why the wording checks below read the ONE expression in serve.cjs that
// actually becomes HTML rather than the file around it.
console.log('\n  The environment band in the resident app');
{
  const BAND = path.join(ROOT, 'apps/mobile/src/components/EnvironmentBanner.tsx');
  const bandRaw = read(BAND);
  const appRaw = read(path.join(ROOT, 'apps/mobile/App.tsx'));
  const envApiRaw = read(path.join(ROOT, 'apps/mobile/src/api/environment.ts'));
  const serveSrc = read(path.join(ROOT, 'apps/mobile/serve.cjs'));
  const controller = read(path.join(ROOT, 'apps/api/src/config/environment.controller.ts'));

  /* Code only, through the one shared stripper (db/stripcomments.js). The copy
     that used to be written out here took out only comments that OCCUPY A WHOLE
     LINE, so a trailing `// …` after real code was read as code. */
  const band = code(bandRaw);
  const app = code(appRaw);
  const envApi = code(envApiRaw);

  // The one expression in serve.cjs that becomes the injected band. Matching
  // against this rather than the whole file means no comment can satisfy any of
  // it, and the match failing at all IS the check that both ids are still there.
  const injected = (serveSrc.match(/'<style id="lg-env-band-style">[\s\S]*?<\/div>';/) || [''])[0];

  // The two sentences, which have to be byte-identical on both sides of the
  // handover or the changeover is visible.
  const HEADLINE_TAIL = 'version of the council app.';
  const CONSEQUENCE = 'It is a copy used for testing, so anything you do here will not reach the council.';

  // --- 1. It exists, and it is mounted where it has to be -------------------
  // "Built and unreachable" is the defect class this product keeps hitting: a
  // component nobody renders protects nobody. Outside the navigator means every
  // screen; BEFORE <AuthProvider> means the sign-in screen too.
  const mounted = /<EnvironmentBanner\s*\/>/.test(app) && /from '\.\/src\/components\/EnvironmentBanner'/.test(app);
  const beforeAuth = /<EnvironmentBanner\s*\/>[\s\S]*<Bootstrap>[\s\S]*<AuthProvider>/.test(app);
  const outsideNav = !/<RootNavigator[\s\S]*<EnvironmentBanner/.test(app);
  if (!/export function EnvironmentBanner\(/.test(band) || !/export function BandView\(/.test(band)) {
    fail('apps/mobile/src/components/EnvironmentBanner.tsx no longer exports EnvironmentBanner / BandView. The resident app is back to having no way at all of saying it is a test copy, which is the state that let a resident report a pothole into a database that gets thrown away.');
  } else if (!mounted) {
    fail('App.tsx no longer renders <EnvironmentBanner />. A band nobody mounts is the "built and unreachable" defect this product keeps shipping. The file can be perfect and every resident still sees nothing.');
  } else if (!beforeAuth || !outsideNav) {
    fail('<EnvironmentBanner /> is no longer mounted outside the navigator and ahead of both <Bootstrap> and <AuthProvider>. All three matter: inside the navigator it appears on some screens and not others; inside the auth gate it appears only AFTER sign-in, and signing in is precisely when somebody handed a test address is looking at the screen; and inside <Bootstrap> it waits on an API address being settled before saying something it already knows from the page it was served by.');
  } else {
    pass('The resident band exists and is mounted on every screen, including the signed-out ones.');
  }

  // --- 2. There is nothing to put it away -----------------------------------
  // The person who would close it is the person who is about to forget, and the
  // closing would be remembered for the rest of the session, which is exactly
  // the period the mistake is made in.
  const controls = ['Pressable', 'TouchableOpacity', 'TouchableHighlight', 'onPress', 'Button',
    'tabIndex', 'dismiss', 'onClose', 'setHidden', 'Ionicons']
    .filter((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(band));
  if (controls.length) {
    fail(`The resident environment band has grown something to close it or press: ${controls.join(', ')}. It must have NO dismiss control of any kind. The resident who closes it is the resident who then reports a pothole into a copy, and a closed band stays closed for the rest of the session. Same rule as apps/web/src/EnvironmentBanner.tsx.`);
  } else {
    pass('The band carries no control of any kind to close it, press it or focus it.');
  }

  // --- 3. It is not gated behind a sign-in ----------------------------------
  // Three independent ways it could become sign-in-only, so all three are
  // checked: the route could stop being public, the app could start sending a
  // session with the probe, or the probe could be routed through the client that
  // signs people out on a 401.
  const routePublic = /@Public\(\)\s*@Get\('environment'\)/.test(controller.replace(/\s*\n\s*/g, ' '));
  const noAuthHeader = !/Authorization/.test(envApi) && !/getAuthToken/.test(envApi);
  const notThroughClient = !/from '\.\/client'/.test(envApi) && !/api\/client/.test(band);
  if (!routePublic) {
    fail('GET /environment in apps/api/src/config/environment.controller.ts is no longer @Public(). The resident band reads it before anybody has signed in, because the person checking which app they have been given is usually looking at the sign-in screen. (The API is not this suite\'s to change. If the route genuinely has to be authenticated, the band needs another source, not a widened route.)');
  } else if (!noAuthHeader || !notThroughClient) {
    fail('The resident band\'s environment probe has picked up the session. It must not: it runs on the sign-in screen where there is no session, and routing it through api/client.ts would let a probe on every cold start turn a 401 into a forced sign-out.');
  } else {
    pass('The band reads a public route with no session, so it is right on the sign-in screen too.');
  }

  // --- 4. A live region written out by hand (WCAG 1.4.1, 4.1.3) -------------
  // react-native-web 0.19 maps accessibilityState to nothing at all, and this
  // repo has paid for that lesson more than once. The attributes a browser
  // actually receives are the aria-* ones, so they are written literally.
  const hasRole = /role="alert"/.test(band);
  const hasLive = /aria-live="assertive"/.test(band);
  const hasName = /aria-label=\{/.test(band);
  if (!hasRole || !hasLive || !hasName) {
    fail(`The resident band is no longer an announced alert with a name of its own. role="alert": ${hasRole}, aria-live="assertive": ${hasLive}, aria-label: ${hasName}. A pink strip communicates nothing to a screen-reader user and nothing to somebody who cannot distinguish it (WCAG 1.4.1), and react-native-web does not map accessibilityState anywhere, so these have to be written as aria-* by hand rather than left to the accessibility* family.`);
  } else if (/accessibilityState/.test(band)) {
    fail('The resident band has started using accessibilityState. react-native-web 0.19 maps it to NOTHING: it reaches no attribute, no property and no screen reader. Whatever it was meant to say has to be written as an aria-* attribute.');
  } else {
    pass('The band announces itself through hand-written aria-* attributes rather than through accessibilityState.');
  }

  // --- 5. Production raises nothing, and is never guessed -------------------
  // The asymmetry is deliberate: a resident does not benefit from being told
  // they are in the real system, and a band on every screen for ever teaches
  // people to stop seeing bands. What must NOT happen is the opposite, a stale
  // setting on the static server leaving a warning standing on a real council's
  // app, so an explicit production answer has to take it down.
  const configClearsProduction = /name === 'production'/.test(band) && /return null/.test(band);
  const answerClearsProduction = /if \(answer\.isProduction\) return null;/.test(band);
  const noAnswerChangesNothing = /if \(!answer\) return current;/.test(band);
  const noProductionChip = !/Production environment|live system|real system/i.test(band);
  if (!configClearsProduction || !noProductionChip) {
    fail(`The resident band no longer stays silent on production. Clears on a production config: ${configClearsProduction}, no production indicator: ${noProductionChip}. Residents get the abnormal case and nothing else. (The staff app's always-on chip exists because an officer chooses between two windows all day; a resident has one app, and a permanent banner saying everything is normal is a banner nobody reads.)`);
  } else if (!answerClearsProduction) {
    fail('An explicit production answer from the API no longer CLEARS the band. That is the half that matters most: the static server and the API are configured separately, so a resident server started from a stale test setting would leave a warning standing on a production system and teach every resident to ignore the band that matters.');
  } else if (!noAnswerChangesNothing) {
    fail('The band now treats "no answer" as an answer. A probe that timed out knows nothing, so it must leave whatever the page was already saying exactly as it was, because the alternative is clearing a true band because the API was slow to start.');
  } else {
    pass('Production raises nothing, and an explicit production answer takes a stale band down.');
  }

  // --- 6. Non-production raises it, in the resident's words ------------------
  // The staff band says "You are logged into the Test environment". A resident
  // did not choose an environment, does not have two windows open and has never
  // heard the word used that way. Both sides of the handover have to say the
  // same thing, or the changeover from the server's band to the app's is visible
  // as a flicker of different words.
  const bandSaysIt = band.includes(HEADLINE_TAIL) && band.includes(CONSEQUENCE);
  const serverSaysIt = injected.includes(HEADLINE_TAIL) && injected.includes(CONSEQUENCE);
  const notStaffWording = !/You are logged into the/.test(band);
  if (!bandSaysIt || !serverSaysIt) {
    fail(`The two halves of the resident band no longer say the same words. App: ${bandSaysIt}, serve.cjs: ${serverSaysIt}. The static server paints the band before the bundle has parsed and the app takes it over a moment later; if the wording drifts, the resident sees the sentence change under them. Expected both to carry "${HEADLINE_TAIL}" and "${CONSEQUENCE}".`);
  } else if (!notStaffWording) {
    fail('The resident band has picked up the staff sentence ("You are logged into the … environment"). A resident did not choose an environment, does not have two windows open and has never heard the word used that way, and the reassuring half of the staff sentence is addressed to a council officer, not to them.');
  } else {
    pass('A non-production install raises the band, in words written for the person holding the phone.');
  }

  // --- 7. The app takes the server's band over, rather than doubling it -----
  // serve.cjs paints plain HTML before the bundle parses, which is the true
  // first paint and the only thing that survives the bundle failing to load.
  // Once the app has something of its own to say it has to remove BOTH elements
  // the band and the style rule, which carries an !important body padding that
  // would otherwise outrank the app's measured one.
  const retiresBoth = /'lg-env-band', 'lg-env-band-style'/.test(band);
  const serverHasBandId = /id="lg-env-band"/.test(injected);
  if (!injected) {
    fail('serve.cjs no longer injects the first-paint band as one <style id="lg-env-band-style"> … <div id="lg-env-band"> expression. Those ids are the handover: the app finds them by id and takes them down when it takes over. Without them the resident gets two bands, or a band the API can never clear.');
  } else if (!serverHasBandId || !retiresBoth) {
    fail(`The handover between the server's first-paint band and the app's is broken. Server band id present: ${serverHasBandId}, app retires both elements: ${retiresBoth}. Removing only the band leaves "body { padding-top: 44px !important }" behind, which outranks the app's measured padding and leaves a band-sized gap at the top of a production install.`);
  } else {
    pass('The app takes the server\'s first-paint band over by id, style rule included, so there is never a second band and never an orphaned gap.');
  }

  // --- 8. Measured, not written down, and not the council's colour ----------
  // The band wraps to two lines on a narrow phone, grows with the browser's
  // larger-text setting and grows again on a long label ("Pre-production"). A
  // constant would leave either a warning-coloured gap or the top of the app
  // underneath the band, the same reasoning as the staff app's --lg-chrome-top.
  // `getBoundingClientRect().height`, not merely `getBoundingClientRect`, because the
  // guard above the measurement mentions the method too, so the loose form of
  // this check passed happily with the height replaced by a constant.
  const measured = /getBoundingClientRect\(\)\.height/.test(band) && /ResizeObserver/.test(band);
  const publishes = /--lg-chrome-top/.test(band) && /paddingTop = /.test(band);
  const borderBox = /boxSizing = 'border-box'/.test(band);
  // Since the council theme (Styling R1) the band reads colors.environment,
  // which is #a4004b in theme.defaults.json and which no theme may change:
  // the server refuses it, and the app skips it even if one arrived.
  const defaultsJson = read(path.join(ROOT, 'apps/mobile/src/theme.defaults.json'));
  const themeTs = read(path.join(ROOT, 'apps/mobile/src/theme.ts'));
  const schemaTs = read(path.join(ROOT, 'apps/api/src/theme/theme.schema.ts'));
  const ownColour = (/#a4004b/.test(band) && !/colors\./.test(band))
    || (/colors\.environment/.test(band) && !/colors\.(brand|accent|primary)/.test(band)
      && /"environment": "#a4004b"/.test(defaultsJson)
      && /key === 'environment'\) continue/.test(themeTs)
      && /FIXED = new Set\(\[[^\]]*'colors\.environment'/.test(schemaTs));
  if (!measured || !publishes) {
    fail(`The band's height is no longer measured. getBoundingClientRect + ResizeObserver: ${measured}, published as --lg-chrome-top and body padding: ${publishes}. There is no correct constant: the sentence wraps at 320px, grows with the browser's text-size setting and grows again on a long environment name, and a stale number leaves either a pink gap or the top of the app hidden under the band.`);
  } else if (!borderBox) {
    fail('The band pads the body without setting box-sizing: border-box. The exported page sets html/body to height:100%, body to overflow:hidden and #root to height:100% (Expo\'s own reset in dist/index.html), so padding a content-box body makes the document a band taller than the window and clips the bottom band-height of the app (the offline strip among it) straight off the screen.');
  } else if (!ownColour) {
    fail('The resident band is no longer painted in its own literal colour. Every other surface in this app is derived from the COUNCIL\'S colour at run time (theme.ts), which is exactly why the band must not be: a council\'s brand could be anything, including a magenta indistinguishable from a warning or a pale tint that fails contrast against white text. A warning the same colour as the furniture is not a warning.');
  } else {
    pass('The band measures its own height, publishes it, and is painted in a colour no council can configure.');
  }
}


// ---------------------------------------------------------------------------
// WHAT THE WEB BUILD ACTUALLY READS: the resident app's accessibility contract.
// ---------------------------------------------------------------------------
// One fact sits underneath every check in this section, and it has been
// re-learned by measurement three times now:
//
//     react-native-web 0.19 maps `aria-*` and IGNORES `accessibilityState`
//     ENTIRELY. It drops `aria-atomic` too.
//
// The web PWA is the build councils serve. So a state declared the React Native
// way — `accessibilityState={{ checked }}`, `{{ disabled }}`, `{{ expanded }}` —
// reaches nothing at all in front of a resident, while looking completely
// correct in the source and in a code review. Every state in this app is
// therefore written out as an aria attribute by hand, with accessibilityState
// kept beside it for the native builds, and this section fails the build if any
// of that is quietly undone.
//
// These are source checks, like the rest of this file, but every one of them
// was written against a defect OBSERVED IN A RUNNING CHROMIUM driving the
// exported PWA, and the numbers quoted in the failure messages are measured
// ones rather than estimates.
console.log('\n  The resident app’s accessibility contract (what the web build reads)');
{
  const MOBILE = path.join(ROOT, 'apps/mobile');
  const SRC = path.join(MOBILE, 'src');

  /** Code only, so a check can never find its own subject described in the prose
   *  above it and pass for ever. The one shared stripper, db/stripcomments.js —
   *  and it matters most in this section, which is the only one that walks the
   *  WHOLE of apps/mobile/src: the copy that used to be written out here missed
   *  the resident document picker (a wildcard in its own accept string), the
   *  startup screens and the push contract (a brace followed by a block comment),
   *  and it read a trailing `// …` after real code as code. */
  const codeOnly = code;

  /** Every .tsx/.ts under apps/mobile/src, as { file, raw, code }. */
  const walk = (dir, out = []) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(name)) out.push({ file: path.relative(ROOT, full), raw: fs.readFileSync(full, 'utf8') });
    }
    return out;
  };
  const files = fs.existsSync(SRC) ? walk(SRC) : [];
  for (const f of files) f.code = codeOnly(f.raw);
  if (!files.length) fail('No resident-app source was found under apps/mobile/src, so none of the accessibility checks below ran.');

  const codeOf = (rel) => codeOnly(read(path.join(ROOT, rel)));

  // --- 1. The live region exists BEFORE its message ---------------------------
  // A live region is a promise made in advance: assistive technology watches an
  // element it already knows about and speaks what changes inside it. The shared
  // Banner used to be created at the same moment as its message —
  // `{!!error && <Banner …>}` — so before a submit there was no live region on
  // the screen at all, and what arrived was not a change inside a watched region
  // but a brand-new element. Measured on the running app: the sign-in screen
  // held ZERO live regions before the submit and one after; a blind resident
  // pressed Sign in, heard silence, and the reason was painted somewhere they
  // had no reason to look (WCAG 4.1.3 Status Messages, AA; 3.3.1 at A).
  const uiSrc = codeOf('apps/mobile/src/components/ui.tsx');
  const bannerAlwaysRenders = /const empty = children === null/.test(uiSrc) && /styles\.bannerEmpty/.test(uiSrc);
  const bannerIsLive = /aria-live=\{kind === 'error' \? 'assertive' : 'polite'\}/.test(uiSrc)
    && /role=\{kind === 'error' \? 'alert' : 'status'\}/.test(uiSrc);
  if (!bannerAlwaysRenders) {
    fail('components/ui.tsx: <Banner> no longer renders its container when it has nothing to say. A live region that is created together with its message is a region assistive technology was never watching, so nothing is announced — measured as zero live regions on the sign-in screen before a failed submit and one after (WCAG 4.1.3). The container must always render, empty and drawing nothing, and only its TEXT may be written.');
  } else if (!bannerIsLive) {
    fail('components/ui.tsx: <Banner> no longer writes its own aria-live and role. react-native-web maps aria-* and nothing else reliably, so accessibilityLiveRegion on its own is not something to depend on for the build councils actually serve.');
  } else {
    pass('The shared Banner is a live region that is on the screen before it has anything to say.');
  }

  // --- 2. …and no screen guards one back into existence ----------------------
  // The fix above is worth nothing if a screen re-introduces
  // `{!!error && <Banner …>}`, which is how it was written in 49 places.
  {
    const guarded = [];
    for (const f of files) {
      if (!/apps[\\/]mobile[\\/]src[\\/](screens|components)[\\/]/.test(f.file)) continue;
      const re = /(&&|\?)\s*<Banner\s+kind=\{?["']?(error|success)/g;
      if (re.test(f.code)) guarded.push(path.basename(f.file));
    }
    if (guarded.length) {
      fail(`These screens guard a status Banner behind the very state it announces: ${guarded.join(', ')}. Written that way the region does not exist until the message does, so there is nothing for a screen reader to have been watching (WCAG 4.1.3). Render <Banner kind="error">{error}</Banner> unconditionally — it draws nothing while the message is empty.`);
    } else {
      pass('No screen guards a status Banner behind the state it is there to announce.');
    }
  }

  // --- 3. Errors are tied to the boxes they are about ------------------------
  // "Incorrect email or password" was spoken once the region landed, and tied to
  // nothing: measured on the running app, aria-invalid and aria-describedby were
  // BOTH null on every field on every screen, including the two sign-in boxes
  // after a failed sign-in. A screen-reader user moving back up the form got no
  // signal about which box to fix (WCAG 3.3.1 Error Identification, Level A).
  const fieldTies = /aria-describedby=\{describe\}/.test(uiSrc)
    && /aria-invalid=\{isInvalid \? true : undefined\}/.test(uiSrc)
    && /aria-required=\{required \? true : undefined\}/.test(uiSrc);
  const signIn = codeOf('apps/mobile/src/screens/SignInScreen.tsx');
  const signInTies = (signIn.match(/describedBy=\{error \? ERROR_ID : undefined\}/g) || []).length >= 2
    && (signIn.match(/invalid=\{!!error\}/g) || []).length >= 2
    && /<Banner kind="error" nativeID=\{ERROR_ID\}>/.test(signIn);
  if (!fieldTies) {
    fail('components/ui.tsx: the shared Field no longer writes aria-invalid, aria-describedby and aria-required. These are the three attributes the web build reads; an error that is only red text below a box is related to it by position alone, which a screen reader cannot see and a colour-blind resident cannot use (WCAG 3.3.1, 1.4.1).');
  } else if (!signInTies) {
    fail('SignInScreen no longer ties "Incorrect email or password" to the two boxes it is about. The wording deliberately stays in one banner (naming which of the two was wrong would tell an attacker whether an address is registered), so the banner carries an id and BOTH fields point at it with describedBy and say invalid. Without that the message is announced and belongs to nothing.');
  } else {
    pass('Form errors are tied to the fields they are about, on sign-in and through the shared Field.');
  }

  // --- 4. No state is left to accessibilityState alone -----------------------
  // The whole reason this section exists. Every accessibilityState key must have
  // its aria twin on the same element, except on a React Native <Switch>, which
  // renders a real <input type="checkbox"> that carries `checked` and `disabled`
  // as genuine DOM attributes.
  {
    const TWINS = {
      checked: ['aria-checked'],
      selected: ['aria-selected', 'aria-checked', 'aria-pressed'],
      // `accessibilityDisabled` counts, and on a Pressable it is the ONLY one
      // of the three that reaches the DOM: react-native-web's Pressable spreads
      // the caller's props first and then overwrites aria-disabled with its own
      // `disabled` prop. See check 14.
      disabled: ['aria-disabled', 'disabled={', 'accessibilityDisabled'],
      expanded: ['aria-expanded'],
      busy: ['aria-busy'],
    };
    const orphans = [];
    for (const f of files) {
      const lines = f.code.split('\n');
      lines.forEach((line, i) => {
        const m = line.match(/accessibilityState=\{\{([^}]*)\}\}/);
        if (!m) return;
        // The element this sits on, as the lines around it. Generous on purpose:
        // a false pass here is better than a check nobody can keep green.
        const window = lines.slice(Math.max(0, i - 14), i + 15).join('\n');
        if (/<Switch\b/.test(window)) return;      // a real checkbox carries its own state
        for (const key of Object.keys(TWINS)) {
          if (!new RegExp('\\b' + key + '\\s*:').test(m[1])) continue;
          if (TWINS[key].some((t) => window.includes(t))) continue;
          orphans.push(`${path.basename(f.file)}:${i + 1} (${key})`);
        }
      });
    }
    if (orphans.length) {
      fail(`These controls declare a state ONLY through accessibilityState, which react-native-web 0.19 maps no part of, so on the web build councils serve they reach nothing at all: ${orphans.join(', ')}. Write the aria twin out by hand beside it (aria-checked, aria-selected, aria-pressed, aria-disabled, aria-expanded, aria-busy) and keep accessibilityState for the native builds. This is WCAG 4.1.2 Name, Role, Value at Level A, and it is invisible in review because the source looks right.`);
    } else {
      pass('Every state in the resident app is written as an aria attribute the web build can read.');
    }
  }

  // --- 5. A day that cannot be chosen says so -------------------------------
  // Up to thirty cells a month. The `disabled` prop alone works only because
  // react-native-web happens to turn a Pressable's `disabled` into aria-disabled
  // and tabindex -1; that is an implementation detail of one library version
  // holding up a 4.1.2 obligation.
  const cal = codeOf('apps/mobile/src/components/Calendar.tsx');
  const calStates = /aria-disabled=\{off \? true : undefined\}/.test(cal)
    && /tabIndex=\{off \? -1 : 0\}/.test(cal)
    && /aria-checked=\{isSel\}/.test(cal);
  const calNames = /accessibilityLabel=\{off \? `\$\{dayName\}, not available` : dayName\}/.test(cal);
  if (!calStates) {
    fail('components/Calendar.tsx: a day cell no longer writes aria-disabled, aria-checked and its own tabIndex. Measured before this was added: thirty day cells a month were focusable radio buttons announced as available and unselected, and pressing Enter on one did nothing (WCAG 4.1.2, Level A).');
  } else if (!calNames) {
    fail('components/Calendar.tsx: an unavailable day no longer SAYS it is unavailable in its name. Being drawn fainter is not something a screen reader can see, and a resident should not have to press a date to discover it is not on offer.');
  } else {
    pass('Calendar day cells carry their own disabled and checked state, and an unavailable day says so.');
  }

  // --- 6. Decorative icons are out of the accessibility tree -----------------
  // An icon font draws with Unicode PRIVATE USE AREA codepoints, and a browser
  // computes a control's name from its text content, so every icon was joining
  // the name of whatever contained it: measured at 263 accessible names across
  // the fifteen drawer destinations, fifteen of them on interactive controls
  // ("<glyph> 158 Beardy St", "<glyph> Booking VH0005"). A screen reader says
  // nothing, or "private use character", or the hex; voice control cannot match
  // a name it cannot pronounce (WCAG 1.1.1 and 4.1.2 at A, 2.5.3 for voice).
  {
    const ICONS = 'apps/mobile/src/components/icons.tsx';
    const iconsSrc = codeOf(ICONS);
    const hidesByDefault = /'aria-hidden': true/.test(iconsSrc)
      && /accessibilityElementsHidden: true/.test(iconsSrc)
      && /importantForAccessibility: 'no-hide-descendants'/.test(iconsSrc);
    const namedStaysVisible = /role: 'img'/.test(iconsSrc);
    const raw = files.filter((f) => /from '@expo\/vector-icons'/.test(f.code) && !f.file.endsWith('components/icons.tsx'))
      .map((f) => path.basename(f.file));
    if (!fs.existsSync(path.join(ROOT, ICONS)) || !hidesByDefault || !namedStaysVisible) {
      fail(`components/icons.tsx no longer hides a decorative icon from assistive technology by default (hidden: ${hidesByDefault}, named icons exposed as images: ${namedStaysVisible}). That one wrapper is what keeps a private-use codepoint out of 263 accessible names; doing it at the call site instead means the next icon added misses it.`);
    } else if (raw.length) {
      fail(`These files import Ionicons straight from '@expo/vector-icons' instead of from the wrapper in components/icons.tsx: ${raw.join(', ')}. Every icon they draw puts an unpronounceable private-use character into the accessible name of whatever contains it (WCAG 1.1.1, 4.1.2). Import { Ionicons } from the wrapper; it takes the same props.`);
    } else {
      pass('Every icon in the resident app goes through the wrapper that keeps it out of the accessibility tree.');
    }
  }

  // --- 7. Nothing is lost at 200% zoom --------------------------------------
  // Measured at a 195px layout viewport (200% of a 390px phone) with no
  // horizontal page scroll to reach anything past the edge: 69 elements clipped
  // on Service Requests, 11 on Venue Bookings. The screen's own title rendered
  // as "M.", a request number as "Req…", and at 320px a booking's end time ran
  // off the right-hand edge (WCAG 1.4.4 Resize Text and 1.4.10 Reflow, AA).
  {
    const header = codeOf('apps/mobile/src/components/AppHeader.tsx');
    const titleWraps = /numberOfLines=\{tight \? 2 : 1\}/.test(header) && /width: tight \? 0 :/.test(header);
    const srs = codeOf('apps/mobile/src/screens/ServiceRequestsScreen.tsx');
    const vb = codeOf('apps/mobile/src/screens/VenueBookingsScreen.tsx');
    const cardsWrap = /dates: \{ flexDirection: 'row', flexWrap: 'wrap'/.test(srs)
      && /top: \{ flexDirection: 'row', flexWrap: 'wrap'/.test(srs)
      && /when: \{ flexDirection: 'row', flexWrap: 'wrap'/.test(vb);
    if (!titleWraps) {
      fail('components/AppHeader.tsx: the screen title no longer wraps, or the blank that balances it no longer collapses, on a narrow window. At a 195px layout viewport the left cluster took 80px and the spacer reserved 80 more, leaving the title 19 of the 179 available — so "My Service Requests" rendered as "M." with no way to scroll to the rest (WCAG 1.4.4). A perfectly centred unreadable title is the wrong trade.');
    } else if (!cardsWrap) {
      fail('A list card row has lost its flexWrap. A row without it does not overflow visibly, it CLIPS: the Created/Due pair and the From/To pair ran straight off the right edge of a zoomed screen with no page scroll to reach them, so a low-vision resident could not tell when a request was due or when a booking ended (WCAG 1.4.4, 1.4.10). Same trap PillRow exists to close.');
    } else {
      pass('The header title and the list cards wrap rather than clip when the window is narrow.');
    }
  }

  // --- 8. The survey's free-text answer is named after its question ----------
  // It was named only by its placeholder, so every free-text box in every
  // council survey computed the same accessible name, "Your answer" — and the
  // placeholder disappears the moment anything is typed. It was the one
  // unlabelled input on thirty-nine screens (WCAG 3.3.2, 4.1.2, 2.4.6).
  {
    const survey = codeOf('apps/mobile/src/screens/ConsultationSurveyScreen.tsx');
    const named = (survey.match(/placeholder="Your answer" accessibilityLabel=\{q\.prompt\}/g) || []).length;
    const anon = (survey.match(/placeholder="Your answer"(?! accessibilityLabel)/g) || []).length;
    if (named < 2 || anon > 0) {
      fail(`ConsultationSurveyScreen: ${anon} free-text answer box(es) are named only by the placeholder "Your answer". Every question in every survey then announces the same name, and the name vanishes as soon as the resident starts typing (WCAG 3.3.2 Labels or Instructions and 4.1.2, Level A). Pass the question as accessibilityLabel, the way the Suburb field a dozen lines below already does.`);
    } else {
      pass('Every survey free-text answer is named after the question it answers.');
    }
  }

  // --- 9. The card forms say what each box is for ---------------------------
  // Both declared autoComplete="on", which permits autofill without saying what
  // to fill, so a browser filled none of them. The resident this costs is the
  // one for whom retyping a sixteen-digit number from a card held in the other
  // hand IS the hard part of paying (WCAG 1.3.5 Identify Input Purpose, AA).
  {
    const TOKENS = ['cc-name', 'cc-number', 'cc-exp-month', 'cc-exp-year', 'cc-csc'];
    const bad = [];
    /* THREE card forms now, not two: a resident can pay a permit fee in the app.
       The list is written out rather than globbed on purpose — a new card form
       nobody adds here is a card form nobody checked — and the failure names the
       file that dropped a token. */
    const CARD_FORMS = [
      'apps/mobile/src/screens/PayRatesScreen.tsx',
      'apps/mobile/src/screens/VenueBookingDetailScreen.tsx',
      'apps/mobile/src/screens/PayPermitScreen.tsx',
    ];
    for (const rel of CARD_FORMS) {
      const s = codeOf(rel);
      const missing = TOKENS.filter((t) => !s.includes(`autoComplete="${t}"`));
      if (missing.length) bad.push(`${path.basename(rel)} (missing ${missing.join(', ')})`);
    }
    if (bad.length) {
      fail(`A card payment form no longer declares the card autocomplete purposes: ${bad.join('; ')}. "on" tells the browser only that autofill is allowed and nothing about what to put in the box, so nothing is filled (WCAG 1.3.5, AA). The five tokens are cc-name, cc-number, cc-exp-month, cc-exp-year and cc-csc.`);
    } else {
      pass(`All ${CARD_FORMS.length} card payment forms declare the cc-* purposes a browser can actually fill.`);
    }
  }

  // --- 10. "Forgotten your password?" says which way it is ------------------
  {
    const ok = /aria-expanded=\{showForgot\}/.test(signIn) && /aria-controls=\{showForgot \? FORGOT_PANEL_ID : undefined\}/.test(signIn);
    if (!ok) {
      fail('SignInScreen: "Forgotten your password?" no longer declares aria-expanded. It is a disclosure — pressing it reveals the explanation below — and without the state a screen-reader user presses a button, hears nothing, and the panel appears silently underneath (WCAG 4.1.2 Name, Role, Value, Level A).');
    } else {
      pass('The sign-in disclosure says whether it is open.');
    }
  }

  // --- 11. One named dialog, a real menu inside it, and a heading -----------
  // react-native-web's Modal renders its OWN full-screen `role="dialog"
  // aria-modal="true"` View into a portal whether the app declares one or not,
  // so a panel that declared a second dialog announced two nested modal dialogs
  // with the outer one nameless. And role="menu" on a ScrollView looks right and
  // is wrong in the DOM: react-native-web renders the scroller as an outer div
  // wrapping an inner content container, so every item became a grandchild —
  // measured as 16 menu items, one menu, and zero of the items owned by it.
  // A menuitem with no menu parent is dropped rather than announced.
  {
    const header = codeOf('apps/mobile/src/components/AppHeader.tsx');
    const venues = codeOf('apps/mobile/src/screens/VenuesScreen.tsx');
    const srs = codeOf('apps/mobile/src/screens/ServiceRequestsScreen.tsx');
    const modalsNamed = /<Modal[^>]*\{\.\.\.\(\{ 'aria-label': 'Main menu' \} as any\)\}/.test(header)
      && /'aria-label': `Actions for \$\{v\.name\}`/.test(venues)
      && /'aria-label': `Actions for request \$\{r\.referenceNumber\}`/.test(srs);
    const noInnerDialog = !/role="dialog"/.test(header) && !/role="dialog"/.test(venues) && !/role="dialog"/.test(srs);
    const menuOnAView = /<View role="menu" aria-label="Council services">/.test(header)
      && !/<ScrollView role="menu"/.test(header)
      && /<View role="menu" aria-label=\{`Actions for/.test(venues)
      && /<View role="menu" aria-label=\{`Actions for/.test(srs);
    const sheetsHaveHeadings = /accessibilityRole="header" aria-level=\{2\} style=\{styles\.sheetTitle\}/.test(venues)
      && /accessibilityRole="header" aria-level=\{2\} style=\{styles\.sheetTitle\}/.test(srs)
      && /accessibilityRole="header" aria-level=\{2\} style=\{styles\.badgeName\}/.test(header);
    // The panels must also stay OUT of the tab order. react-native-web makes a
    // Pressable focusable whether it asks to be or not, and each of these has an
    // onPress only to stop a tap on the panel closing the sheet. While the panel
    // also declared role="dialog" a focus stop on it read as deliberate; with
    // the dialog on the <Modal> where it belongs, an untagged one is an
    // anonymous focusable div whose computed name is the whole sheet run
    // together, sitting between the trigger and the first item.
    const panelsNotTabStops = (header.match(/tabIndex=\{-1\}/g) || []).length >= 2
      && (venues.match(/tabIndex=\{-1\}/g) || []).length >= 2
      && (srs.match(/tabIndex=\{-1\}/g) || []).length >= 2;
    if (!modalsNamed || !noInnerDialog) {
      fail(`The drawer or an action sheet has gone back to declaring its own dialog (named on the Modal: ${modalsNamed}, no second dialog inside: ${noInnerDialog}). react-native-web's Modal is already a dialog and already aria-modal, so a second one inside it announces two nested modal dialogs and the outer, which is the one a screen reader enters first, has no name at all (WCAG 4.1.2). Name the <Modal> and leave the panel as a panel.`);
    } else if (!menuOnAView) {
      fail('role="menu" has moved back onto a ScrollView, or off the container entirely. react-native-web renders a ScrollView as an outer scrolling div wrapping an inner content container, so the role lands on the outer div and every menuitem becomes a grandchild — measured as 16 items, one menu and zero of them owned by it. A menuitem with no menu parent is dropped by assistive technology rather than announced (WCAG 1.3.1, 4.1.2).');
    } else if (!panelsNotTabStops) {
      fail('The drawer panel or an action-sheet panel is back in the tab order (each of the three files needs a tabIndex={-1} on BOTH the scrim and the panel). Measured with the drawer open: a focusable div with no role, whose accessible name was the entire menu run together — "Jean, GloriaHomeNotificationsService Requests…" — sitting between the menu button and the first menu item (WCAG 4.1.2). A mouse and a finger do not use tabindex, so click-to-close is unaffected.');
    } else if (!sheetsHaveHeadings) {
      fail('The drawer or an action sheet has lost its heading. While one of these is open, aria-modal makes it the WHOLE of what a screen reader can see, and a region with no heading has nothing to navigate by (WCAG 1.3.1, Level A).');
    } else {
      pass('The drawer and both action sheets are one named dialog, holding a real menu, with a heading.');
    }
  }

  // --- 12. Every switch answers to both keys --------------------------------
  // Thirteen custom switches took Enter and not Space; twelve native ones took
  // Space and not Enter, on the same screen. Both are operable, so this is 3.2.4
  // Consistent Identification (AA) at worst — and the key that worked on the
  // last switch doing nothing on the next one is a poor thing to hand anybody.
  {
    const inputs = codeOf('apps/mobile/src/components/inputs.tsx');
    const helpers = /export const switchTakesSpaceToo/.test(inputs) && /export const switchTakesEnterToo/.test(inputs);
    const ns = codeOf('apps/mobile/src/screens/NotificationSettingsScreen.tsx');
    const usedOnNative = (ns.match(/\{\.\.\.switchTakesEnterToo\(/g) || []).length >= 3;
    const usedOnCustom = /\{\.\.\.switchTakesSpaceToo\(/.test(ns);
    if (!helpers) {
      fail('components/inputs.tsx no longer exports switchTakesSpaceToo / switchTakesEnterToo. Each adds only the key its kind of control does not already handle, which is what stops a press toggling a switch twice.');
    } else if (!usedOnNative || !usedOnCustom) {
      fail(`Notification Settings has switches that answer to only one key (native switches taking Enter: ${usedOnNative}, the custom chip taking Space: ${usedOnCustom}). Both kinds sit on the same screen, so a resident learns a key on one switch and finds it does nothing on the next (WCAG 3.2.4, AA). The ARIA switch pattern specifies Space, and everybody expects Enter.`);
    } else {
      pass('Every switch on Notification Settings answers to both Enter and Space.');
    }
  }

  // --- 13. The band cannot be got behind by opening the menu ----------------
  // Not a WCAG failure — the band stays in the accessibility tree, so a
  // screen-reader user always got it — but a failure against the band's own
  // rule, which is written at the top of EnvironmentBanner.tsx: "a band you can
  // get behind by opening the menu is a band you can get behind". Measured with
  // the drawer open on a test system: elementFromPoint at the band's own centre
  // returned a drawer element and NONE of the band's width was on top.
  //
  // Raising the z-index again cannot fix it and must not be the answer.
  // react-native-web gives every View `position: relative; z-index: 0`, so the
  // app root is a stacking context of its own and the band's 2147483000 only
  // ever competed inside it, while the drawer is portalled to <body> in a
  // container fixed at z-index 9999. The band publishes its measured height as
  // --lg-chrome-top; the modal overlay is inset by it.
  {
    const band = codeOf('apps/mobile/src/components/EnvironmentBanner.tsx');
    const insets = /\[aria-modal="true"\]'/.test(band)
      && /\{top:var\(--lg-chrome-top,0px\)!important\}/.test(band)
      && /body > div:not\(#root\) > div,/.test(band);
    const bothWays = /insetModalsBelowBand\(true\)/.test(band) && /insetModalsBelowBand\(false\)/.test(band);
    if (!insets) {
      fail('components/EnvironmentBanner.tsx no longer insets react-native-web\'s modal overlay by --lg-chrome-top. With the drawer open, none of the band was on top of it — a sighted resident on a test system who opened the menu saw no warning at all, which is exactly the case the band exists for. A bigger z-index is not the fix and never was: every react-native-web View is its own stacking context at z-index 0, so the band\'s number only ever competed inside the app root while the drawer sat in a body-level portal at 9999.');
    } else if (!bothWays) {
      fail('The modal inset is applied but never taken back (or the reverse). On a production install there is no band and no --lg-chrome-top, so the rule must come off with the band rather than stay behind as a rule about a variable that no longer exists.');
    } else {
      pass('The environment band stays in front of the drawer, by insetting the modal rather than by escalating a z-index.');
    }
  }

  // --- 14. A collection day the council cannot collect on SAYS it is off ----
  //
  // The same criterion as check 5 and a different trap. It has been reported
  // fixed once and measured broken twice, so the mechanism is written out here
  // rather than summarised.
  //
  // MEASURED ON THE SHIPPED BUILD (`a11y-reaudit-2026-09-16a`), on the waste
  // booking calendar, on 26 of that month's 30 day cells:
  //
  //   <div role="radio" tabindex="0" aria-checked="false"
  //        aria-label="Tuesday 1 September, not available">1</div>
  //
  // No aria-disabled in the DOM and no disabled in the accessibility tree: every
  // day the council cannot collect on was announced as an ordinary available
  // radio button (WCAG 4.1.2 Name, Role, Value, Level A). The name said it. The
  // state did not, and the state is what a reader's "list what I can press", a
  // voice-control tool, and any count or filter actually read.
  //
  // TWO THINGS LET IT SURVIVE A FIX AND AN AUDIT.
  //
  // 1. The state was keyed to the wrong flag. aria-disabled was written for
  //    `loading || !info` — a day still being checked, or one the server said
  //    nothing about — and not for a day that simply is not bookable, which is
  //    what covers most of a month: 4 cells against 26 in a demonstration
  //    September. The source read as though the state was declared.
  //
  // 2. On a Pressable, a hand-written aria-disabled does not reach the DOM AT
  //    ALL. react-native-web renders `React.createElement(View, _extends({},
  //    rest, pressEventHandlers, { 'aria-disabled': disabled, ... }))`: the
  //    caller's props are spread FIRST, and Pressable's own `disabled` prop
  //    overwrites them one line later. So the attribute this whole codebase
  //    writes by hand, precisely because accessibilityState reaches nothing, is
  //    itself thrown away on this one component. What lands is
  //    `accessibilityDisabled`, which createDOMProps reads for the same
  //    attribute and Pressable does not touch — and it is the only one that
  //    states the day is off WITHOUT also silencing the press that explains why.
  //
  // So this check follows the wiring instead of matching a line: it finds the
  // day cell, reads which flag its disabled state is spread from, and insists
  // that flag is defined by whether the day can be BOOKED.
  {
    const waste = codeOf('apps/mobile/src/screens/NewWasteBookingScreen.tsx');
    const span = (waste.match(/<Pressable accessibilityRole="radio" key=\{i\}[\s\S]*?style=\{\[styles\.cell/) || [''])[0];
    const spread = /\{\.\.\.unavailable\(([A-Za-z0-9_]+)\)\}/.exec(span);
    const flag = spread ? spread[1] : null;
    const flagDef = flag ? new RegExp('const ' + flag + ' = ([^;]+);').exec(waste) : null;
    // The flag has to be about bookability, not about whether the server's
    // answer has arrived: `!open`, where `const open = !!info?.bookable`.
    const statesTheRightDays = !!flagDef && /!open\b/.test(flagDef[1]);
    const helper = /const unavailable = \(off: boolean\) => \(off \? \{([^}]*)\} : \{\}\);/.exec(waste);
    const usesThePropThatLands = !!helper && /accessibilityDisabled:\s*true/.test(helper[1]);
    // And the name still says it, which is what a screen reader reads out.
    const nameSaysIt = /, not available\. \$\{firstSentence\(/.test(waste) && /', not available'/.test(waste);
    if (!helper || !usesThePropThatLands) {
      fail('apps/mobile/src/screens/NewWasteBookingScreen.tsx no longer declares an unavailable collection day with `accessibilityDisabled`. A hand-written aria-disabled is NOT enough on a Pressable: react-native-web spreads the caller\'s props first and then overwrites aria-disabled with the value of its own `disabled` prop, so the attribute never reaches the DOM — measured absent on 26 of 30 day cells on a build whose source said otherwise. Passing `disabled` would state it and would also stop the press that tells the resident why the day is off, so the state goes on `accessibilityDisabled` and the press stays (WCAG 4.1.2, Level A).');
    } else if (!statesTheRightDays) {
      fail(`apps/mobile/src/screens/NewWasteBookingScreen.tsx: the day cell's disabled state is spread from \`${flag || '(nothing)'}\`${flagDef ? ` = \`${flagDef[1].trim()}\`` : ''}, which is not defined by whether the day can be BOOKED. That is the exact shape of the defect this check exists for: the state was declared for the days still being checked and not for the days the council cannot collect on, which was 26 cells of a 30-day month. Build the flag from \`open\` (\`const off = loading || !open\`), so that a day states the same thing it looks like.`);
    } else if (!nameSaysIt) {
      fail('apps/mobile/src/screens/NewWasteBookingScreen.tsx: an unavailable collection day no longer says so in its name, or no longer carries the council\'s own reason for it. The state is what assistive technology acts on and the name is what it reads out; a resident who hears "Tuesday 1 September" and nothing else has been told the day exists and not that it is off, and should not have to press a day to find out why they cannot have it.');
    } else {
      pass('Every collection day the council cannot collect on carries a disabled state that reaches the web build, and says why in its name.');
    }
  }

  // --- 15. THERE IS NO COUNCIL-STAFF LINK TO SIZE ANY MORE ------------------
  //
  // This check used to hold the "Council staff" / "Sign out (staff)" link on My
  // Account to the 24 by 24 of WCAG 2.2 Target Size (Minimum) (2.5.8, AA). It
  // was the only one of the resident app's sub-24 targets that also failed the
  // spacing exception, and quite a lot of care went into fixing it with a line
  // box rather than padding so the words did not move.
  //
  // The control is gone, and the accessibility work went with it. What that link
  // opened was a STAFF SIGN-IN, offered to every signed-in resident with no gate
  // of any kind, which on success stored a full platform.app_session in this
  // app's localStorage — where resident sign-out did not clear it. The most
  // accessible possible staff door in a resident app is still a staff door.
  //
  // So this asserts the opposite of what it used to, and the assertion belongs
  // here rather than only in db/residentboundarytest.js, because THIS is the
  // suite a future reader will be editing when they wonder why My Account has no
  // staff link and helpfully put one back. It is a smaller check than the one it
  // replaces: the boundary suite carries the real weight, against the shipped
  // bundle as well as the source.
  {
    const acc = codeOf('apps/mobile/src/screens/AccountScreen.tsx');
    const door = /Council staff|staffLink|StaffSignIn|FieldDesigner|canDesign/.exec(acc || '');
    if (door) {
      fail(`apps/mobile/src/screens/AccountScreen.tsx: a council-staff control is back on My Account ("${door[0]}"). A resident app must not offer a staff door at all: the last one stored a staff bearer token in this app's own browser storage and resident sign-out did not clear it, so the next person to use a shared tablet inherited an officer's session. The field designer it existed for lives in the staff web app. See db/residentboundarytest.js.`);
    } else {
      pass('My Account offers no council-staff sign-in, so there is no staff session for a shared device to inherit.');
    }
  }
}


/* ===========================================================================
 * THE THREE CHECKS THAT MISSED A LIVE REGION, AND WHY.
 *
 * The rule "an error a resident is shown has to be announced" was already
 * asserted - and the assertion scanned only src/screens and src/components, for
 * a literal `<Banner kind="error"` preceded by a guard. So it could not see:
 *
 *   PayRatesScreen's card error, which was not a Banner at all but a plain View,
 *   on the one flow where being wrong costs the resident money;
 *   DynamicForm, the renderer behind every form a council publishes, because
 *   lowcode/ is outside the scanned folders and its kind is an expression.
 *
 * Widened to the whole of src, and written against the defect rather than
 * against the spelling of the fix.
 * ======================================================================== */
{
  const SRC = path.join(__dirname, '..', 'apps', 'mobile', 'src');
  const all = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, f.name);
      if (f.isDirectory()) { walk(fp); continue; }
      if (/\.tsx?$/.test(f.name)) all.push(fp);
    }
  })(SRC);
  /* All three checks in this block report a problem by FINDING one, so all three
     pass when the walk reads nothing — which is the shape of check that rots
     silently, and the shape the ratchet below depends on for its number to mean
     anything. So the walk has to have found the app. */
  if (all.length < 80) {
    fail(`Only ${all.length} resident source files were found under apps/mobile/src, so the three checks below — the live-region rule, the rogue-error-Text rule and the tap-target ratchet — are all passing by reading nothing. Fix the walk rather than leaving them.`);
  }

  /* Narrowed to the case that matters, and narrowed deliberately.
     A banner guarded on a PAGE FACT - `{closed && …}` on a consultation that is
     closed, `{paid && …}` on a booking that has a payment - is on the screen when
     the screen mounts and there is nothing to announce: the resident meets it by
     reading. The defect is a banner guarded on a MESSAGE STATE, which by
     definition appears after an action, which is exactly when a live region has
     to have existed beforehand.
     Comments are stripped first, because the fix for this is documented in
     ui.tsx and a check that counts the word in its own explanation is a check
     nobody can satisfy. */
  const MESSAGE_STATE = /^(err|error|\w*Error|banner|msg|message|notice|status|saved|result|warning|feedback)$/i;
  /* One read of each file, through the one shared stripper (db/stripcomments.js),
     shared by all three scans below. The copy that used to sit on the next line
     removed only comments that OCCUPY A WHOLE LINE, and the two scans after it
     read the file raw and stripped nothing at all — so a `<Pressable … hitSlop=`
     written out in a comment explaining the rule counted against the budget, and
     the budget was therefore measuring the explanation as well as the app. */
  const codeOf = new Map();
  for (const fp of all) codeOf.set(fp, codeKeepingLines(fs.readFileSync(fp, 'utf8')));

  const guarded = [];
  for (const fp of all) {
    const src = codeOf.get(fp);
    for (const m2 of src.matchAll(/\{\s*(?:!!|Boolean\()?([\w.?]+)\)?\s*&&\s*<Banner\b/g)) {
      const name = String(m2[1]).split(/[.?]/).filter(Boolean).pop() || '';
      if (!MESSAGE_STATE.test(name)) continue;
      guarded.push(`${path.relative(SRC, fp)}: ${m2[0].slice(0, 44)}`);
    }
  }
  if (guarded.length) {
    fail(`A Banner is rendered only when there is something to say, so it is created at the same instant as its message and a screen reader announces nothing: ${guarded.join('; ')}. Render it unconditionally.`);
  } else {
    pass('Every Banner in the resident app is mounted before it has anything to say, so an error is announced rather than silently appearing.');
  }

  // And the other half: an error shown to a resident that is not a Banner at all.
  const rogue = [];
  for (const fp of all) {
    for (const m2 of codeOf.get(fp).matchAll(/<Text style=\{styles\.errText\}>/g)) rogue.push(path.relative(SRC, fp));
  }
  if (rogue.length) {
    fail(`These screens show a resident an error in a plain Text rather than the app's Banner, so it is not in a live region: ${[...new Set(rogue)].join(', ')}.`);
  } else {
    pass('…and no screen shows an error outside the one component that announces it.');
  }

  /* hitSlop is ignored by react-native-web's Pressable, so a control that relies
     on it is the size of its glyph on the build residents actually run.

     ---- THE ONE RATCHET IN THIS FILE, AND ITS RE-BASELINE -------------------

     SLOP_BUDGET is a ratchet in the same shape as the ones in db/staffnavtest.js:
     the number is what is actually present, written down where it is visible
     rather than parked in somebody's head. LOWER IT as a control is given a real
     width and height. NEVER RAISE IT. At zero, turn it into `=== 0` and delete
     this paragraph.

     It was re-measured from scratch when the comment stripper was fixed, because
     until then this whole suite was reading source with 141 lines of the resident
     app quietly removed (see the stripper section at the top of this file for what
     and why), and every number it printed was wrong by an amount nobody could
     state. A movement UP would have meant the hidden lines held real instances
     that were never counted — the measurement being fixed rather than the app
     getting worse — and would have been recorded here rather than raised quietly.

     IT DID NOT MOVE: 7 → 7, and the budget is lowered from 8 to 7 to match, which
     is what the ratchet asked for and nobody had done.

     That is a claim worth the working, and it was done the only way that answers
     it rather than diffing a total and hoping: this pattern, and the other two in
     this block, were run over the RECOVERED REGIONS ALONE. Not one `<Pressable …
     hitSlop=`, not one `styles.errText`, and not one guarded `<Banner` appears
     anywhere in the 141 lines. The reason is what the regions are: a document
     picker built in TypeScript with no JSX in it at all, two object type
     declarations, a service-worker push handler, a build config and an edit
     payload. What they DID hold was one real defect, now fixed in the product
     rather than accommodated here: startup/Bootstrap.tsx's "Can't reach
     <council>" heading declared no aria-level, so the one screen a resident sees
     when the app cannot reach their council at all was relying on a React Native
     Web default that has already been wrong once in this app. It was hidden twice
     over — the stripper was swallowing those lines, and the heading scan was
     naming two folders that startup/ is not one of. Both are closed. */
  /* ---- 7 → 5, AND THE PATTERN THAT PRODUCED THE OLD 7 WAS WRONG BOTH WAYS ----

     The scan was `/<Pressable[^>]*hitSlop=\{[^}]*\}[^>]*>/`. `[^>]*` cannot
     cross a `>` — and an arrow function in a prop contains one. Every
     `onPress={() => …}` on a Pressable puts a `>` in the middle of the tag, and
     that is how almost every control in this app is written, so the pattern was
     not reading tags at all: it was reading whatever fell between `<Pressable`
     and the first `=>`.

     That failed in BOTH directions at once, which is why the total looked
     stable and was not:

       • FALSE POSITIVES. AppHeader's back button and menu button are
         `<Pressable hitSlop={10} onPress={() => …} style={styles.iconBtn} …>`.
         The match stopped at the arrow, never reached `styles.iconBtn`, and
         reported two correctly sized 44×44 header buttons as offenders.
       • FALSE NEGATIVES, which is the half that matters. Where the arrow comes
         BEFORE hitSlop the tag was never matched at all, so the control was
         invisible to a ratchet whose whole job is to find it. Two were hiding
         there, and both were real: NewCouncillorRequestScreen's remove-attachment
         button (an 18px glyph, the control that discards a file somebody has
         just chosen) and SignInScreen's forgotten-password disclosure (a 24px
         strip on the one screen every resident has to get past). Both are now
         fixed in the PRODUCT — sized 44 — rather than accommodated here.

     So the tag is now found the way the rest of this file finds one, with
     jsxTagEnd, which tracks braces and quotes and therefore ends where the tag
     ends. Two false positives leave, two true positives arrive and are then
     fixed, and the honest number is 5.

     THE BUDGET WENT DOWN, BUT NOT BECAUSE FIVE CONTROLS WERE CONVERTED: seven
     was never the count of anything. Recording that is the point of the note —
     a ratchet's integrity is the explanation beside every movement, not the
     number only ever falling. LOWER IT as a control is given a real width and
     height. NEVER RAISE IT.

     5 → 0, on 2026-10-24, and this is the last movement: all five were given a
     real 44 by 44 in the product. They were the dismiss cross on the
     add-to-home-screen tip, the cross that empties an address field, the five
     stars on the rating row (a 34px glyph with 6px of slop, so the star a
     resident meant was a guess), the Remove on a notification, and the only way
     back off the sign-up screen. Every one of them was a control on the web
     build, which is the build a council's residents actually use, and hitSlop
     does nothing there at all.

     THE CHECK ITSELF WAS ALSO WIDENED, and that part matters more than the five:
     `sized()` recognised an inline minHeight or one of two hard-coded style
     names, which is not how this app is written. A control given 44 by 44 in its
     own StyleSheet entry read as unsized, so the only way to satisfy the ratchet
     was to inline the numbers or to add a third name to the pattern, and both of
     those are a ratchet telling the app how to be written rather than measuring
     whether a thumb can hit the target. It now resolves the style name against
     the file's own StyleSheet and asks for 44, with that resolution tested
     against written-out examples in both directions below. */
  const SLOP_BUDGET = 0;
  const slopOnly = [];
  /* Tag-aware, brace-aware, quote-aware — the same helper §11 uses, kept local
     because that one is scoped to its own block. */
  const tagEnd = (text, start) => {
    let i = start, depth = 0, quote = null;
    while (i < text.length) {
      const c = text[i];
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = null; }
      else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) return i;
      i++;
    }
    return -1;
  };
  const slopTags = (src) => {
    const out = [];
    for (let i = src.indexOf('<Pressable'); i >= 0; i = src.indexOf('<Pressable', i + 1)) {
      const e = tagEnd(src, i);
      if (e < 0) continue;
      const tag = src.slice(i, e + 1);
      if (/hitSlop\s*=/.test(tag)) out.push(tag);
    }
    return out;
  };
  /* SIZED MEANS SIZED, WHEREVER THE SIZE IS WRITTEN.
   *
   * This used to accept an inline `minHeight`/`minWidth` or one of two style
   * names spelled out by hand (`styles.iconBtn`, `styles.navBtn`), which is how
   * almost nothing in this app is written: a control carries `style={styles.X}`
   * and X is a StyleSheet entry at the bottom of the file. So a control given a
   * real 44 by 44 in its own stylesheet entry still read as unsized, and the
   * only way to satisfy the ratchet was to inline the numbers on the tag or to
   * add a third name to the pattern. Both are the ratchet dictating how the app
   * is written rather than measuring whether the target is big enough.
   *
   * It now RESOLVES the style name against the same file's StyleSheet and looks
   * for a minimum of 44, which is the thing the rule is actually about. A style
   * name it cannot find, or one with no minimum on it, still counts. */
  const styleMin = (src, name) => {
    const m = new RegExp(`\\b${name}\\s*:\\s*\\{([^}]*)\\}`).exec(src);
    if (!m) return 0;
    const nums = [...m[1].matchAll(/min(?:Height|Width)\s*:\s*(\d+)/g)].map((x) => Number(x[1]));
    return nums.length ? Math.min(...nums) : 0;
  };
  const sized = (tag, src) => {
    if (/min(?:Height|Width)\s*:\s*(4[4-9]|[5-9]\d|\d{3,})/.test(tag)) return true;
    if (/styles\.(iconBtn|navBtn)/.test(tag)) return true;
    for (const m of tag.matchAll(/styles\.(\w+)/g)) if (styleMin(src, m[1]) >= 44) return true;
    return false;
  };
  for (const fp of all) {
    const src = codeOf.get(fp);
    for (const tag of slopTags(src)) {
      if (!sized(tag, src)) slopOnly.push(`${path.relative(SRC, fp)}: ${tag.replace(/\s+/g, ' ').slice(0, 80)}`);
    }
  }
  /* AND THE SCAN STILL RECOGNISES WHAT IT COUNTS — against written-out examples,
     because this is the assertion that has already been silently wrong once and
     nothing said so. A ratchet compared with `>` goes green when its pattern
     stops matching, which is indistinguishable from the app being converted.
     The arrow-function case is first, because that is the one that was broken. */
  {
    const blind = [];
    const one = (src) => slopTags(src)[0] || '';
    if (!one('<Pressable hitSlop={8} onPress={() => go()}>x</Pressable>')) blind.push('a hitSlop tag whose onPress is an arrow function');
    if (!one('<Pressable onPress={() => go()} hitSlop={8}>x</Pressable>')) blind.push('a hitSlop written AFTER an arrow function');
    if (!one('<Pressable hitSlop={{ top: 8, bottom: 8 }}>x</Pressable>')) blind.push('a hitSlop given as an object');
    if (slopTags('<Pressable onPress={go} style={styles.iconBtn}>x</Pressable>').length) blind.push('it counts a Pressable with no hitSlop at all');
    if (sized('<Pressable hitSlop={8} onPress={() => go()}>', '')) blind.push('it reads an unsized tag as sized');
    if (!sized('<Pressable hitSlop={10} onPress={() => go()} style={styles.iconBtn}>', '')) blind.push('it reads a 44x44 header button as unsized');
    /* AND THE NEW HALF: a style name resolved against the file's own
       StyleSheet, in both directions. This is the change that let the budget
       reach nil, so it is the one most worth testing against a known answer. */
    if (!sized('<Pressable hitSlop={8} style={styles.closeBtn}>',
      "const styles = StyleSheet.create({ closeBtn: { minWidth: 44, minHeight: 44 } });")) blind.push('a 44x44 style resolved from the file');
    if (sized('<Pressable hitSlop={8} style={styles.closeBtn}>',
      "const styles = StyleSheet.create({ closeBtn: { minWidth: 24, minHeight: 24 } });")) blind.push('it reads a 24x24 style as sized');
    if (sized('<Pressable hitSlop={8} style={styles.nowhere}>', 'const styles = StyleSheet.create({});')) blind.push('it reads a style name it cannot find as sized');
    if (blind.length) {
      fail(`The hitSlop scan no longer recognises the shape it counts: BLIND TO ${blind.join('; ')}. Until this passes, the budget below is not measuring anything — a count of zero would mean the pattern stopped matching, not that the resident app was converted.`);
    } else {
      pass('The hitSlop scan still recognises a tap target that relies on hitSlop, in every spelling the app uses, and still reads a sized one as sized.');
    }
  }
  if (slopOnly.length > SLOP_BUDGET) {
    fail(`Tap targets relying on hitSlop, which react-native-web ignores entirely, so they are the size of their glyph: ${slopOnly.length}, budget ${SLOP_BUDGET}. Give the control a real minHeight and minWidth (or styles.iconBtn / styles.navBtn), and LOWER SLOP_BUDGET in this file — never raise it. ${slopOnly.slice(0, 4).join('; ')}`);
  } else {
    pass(`Tap targets are sized rather than relying on hitSlop, which react-native-web ignores entirely (${slopOnly.length} of a budget of ${SLOP_BUDGET}, all minor).`);
  }

  /* ---- THE SHARED CONTROLS ARE 44, AND THAT IS NOT THE SAME RULE AS THE ONE
   *      ABOVE.
   *
   * The budget above is a 24-pixel floor, which is WCAG 2.5.8 at AA, and 810
   * controls were under it before it existed. These are a handful of SHARED
   * styles, each used on many screens, and the number is 44 rather than 24: the
   * figure every platform asks for and the one this app's own screens cite when
   * they argue about it.
   *
   * They were all found by driving the SHIPPED bundle and measuring, which is
   * why none of them had ever tripped anything. Every one cleared 24 and sat
   * three to fifteen pixels under 44:
   *
   *   pillBtn   41  the primary action on nine of the twelve resident screens —
   *                 "Create a Request", "Create Booking", "Book a collection",
   *                 "Apply for a permit", "List my items", "Change Password"
   *   checkRow  42  twelve switches, including the pensioner and notification
   *                 ones on My Account and every checkbox intake field
   *   input     41  the five card fields on Pay My Rates, the one screen in the
   *                 app where a mis-tap costs money
   *   footBtn   41  Close, Save & Close and Sign Out — two of them the only way
   *                 off My Account with the resident's changes kept
   *   removeBtn 15  "Remove" on the noticeboard: destructive, and the smallest
   *                 thing in the app
   *   binLink   32  "See all my bin days"
   *   aiBtn     29  "Fill with AI", the control the whole AI intake exists for
   *
   * Read from the source rather than from a browser, because this suite does not
   * run one; the audit that found them did. minHeight is what is checked because
   * padding is what they all had, and padding is what left them short. */
  {
    const T = [
      ['components/inputs.tsx', 'pillBtn', 'the primary action button on nine of the twelve resident screens'],
      ['components/inputs.tsx', 'checkRow', 'the twelve checkbox rows, including the My Account switches'],
      ['screens/PayRatesScreen.tsx', 'input', 'the five card fields on the rates payment screen'],
      // The permit fee card form, added when the resident could first pay one in
      // the app. Same rule, same reason: a mis-tap on a card form costs money.
      ['screens/PayPermitScreen.tsx', 'input', 'the five card fields on the permit fee payment screen'],
      ['screens/AccountScreen.tsx', 'footBtn', 'Close, Save & Close and Sign Out'],
      ['screens/WasteNoticeboardScreen.tsx', 'removeBtn', '"Remove" on the noticeboard, which is destructive'],
      ['screens/PropertiesScreen.tsx', 'binLink', '"See all my bin days"'],
      ['screens/NewServiceRequestScreen.tsx', 'aiBtn', '"Fill with AI"'],
    ];
    const short = [];
    for (const [rel, key, what] of T) {
      const src = read(path.join(ROOT, 'apps/mobile/src', rel));
      const block = (src.match(new RegExp(`\\b${key}:\\s*\\{[^}]*\\}`)) || [''])[0];
      if (!block) { short.push(`${rel} has no \`${key}\` style any more`); continue; }
      const h = Number((block.match(/minHeight:\s*(\d+)/) || [, 0])[1]);
      if (h < 44) short.push(`${rel} \`${key}\` declares minHeight ${h || 'nothing'} — ${what}`);
    }
    if (short.length) {
      fail(`These shared controls are back under 44 pixels high:\n      ${short.join('\n      ')}\n      Each was measured in the shipped bundle at between 15 and 42. They all clear the 24-pixel budget above, which is why nothing caught them: a rule set at the legal floor does not notice a control that is merely awkward, and these are the controls a resident taps first. Give the style a minHeight, not more padding — padding is what left them short.`);
    } else {
      pass(`The ${T.length} shared controls a resident taps most — the primary button, the checkbox rows, both card forms, the My Account footer, the noticeboard's Remove, the bin-days link and Fill with AI — all declare a 44-pixel minimum.`);
  }
}

/* ---- EVERY NATIVE SWITCH IS BIG ENOUGH TO HIT ------------------------------
 * react-native-web draws `<Switch>` at 40 by 20 CSS pixels, and 20 is under the
 * 24 WCAG 2.2 AA asks of a target (2.5.8). It was found by auditing Notification
 * Settings, which carries thirteen of them in a column and had never been
 * measured — the screen somebody opens precisely because they are struggling
 * with how much the council is sending them.
 *
 * The shared style in components/inputs.tsx fixes the size in one place. This
 * asserts that it is still exported AND that every `<Switch>` in the app wears
 * it, because a style nobody applies is not a fix.
 */
{
  const inputsSrc = code(read(path.join(ROOT, 'apps/mobile/src/components/inputs.tsx')));
  const declared = /export const switchTargetStyle\s*=\s*\{\s*transform:\s*\[\{\s*scale:\s*1\.[3-9]/.test(inputsSrc);
  const bare = [];
  const SRC = path.join(ROOT, 'apps/mobile/src');
  /* Walked here rather than against a list of known files, because the point of
     the check is the switch somebody adds to a screen nobody thought of. */
  const tsxUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return tsxUnder(full);
    return /\.tsx$/.test(e.name) ? [full] : [];
  });
  let seen = 0;
  for (const f of tsxUnder(SRC)) {
    const src = code(read(f));
    for (const m of src.matchAll(/<Switch\b([^>]*?)\/?>/gs)) {
      seen++;
      if (!/switchTargetStyle/.test(m[1])) {
        bare.push(`${path.relative(SRC, f)}: <Switch ${m[1].trim().slice(0, 60)}…`);
      }
    }
  }
  /* A pattern that stops matching goes quietly green, and this one is a regex
     over JSX. If the app still has switches, the scan must still see them. */
  if (!seen) {
    fail('The switch scan found no `<Switch` in the resident app at all. Either every switch has gone, or the scan has stopped matching the way they are written — and a ratchet that matches nothing passes for the wrong reason.');
  }
  if (!declared) {
    fail('components/inputs.tsx no longer exports switchTargetStyle at a scale of at least 1.3. react-native-web draws a Switch at 40 by 20, and 20 is under the 24 by 24 WCAG 2.2 AA asks of a target. The scale is what grows the control AND its target together; a height on the root grows the box and leaves the switch drawn small inside it.');
  } else if (bare.length) {
    fail(`These switches do not wear the shared target style, so they are back at 20 pixels high:\n      ${bare.join('\n      ')}\n      Add style={switchTargetStyle}. A style nobody applies is not a fix.`);
  } else {
    pass('Every native switch in the resident app wears the shared target style, so none of them is the 20-pixel strip react-native-web draws by default.');
    }
  }
}

/* ===========================================================================
 * THE COUNCIL'S OWN WORDING HAS TO REACH BOTH PLACES, OR IT IS WORSE THAN NONE.
 *
 * Migration 0294 and navigation/residentNav.tsx let a council rename a part of
 * this app, move it, and add their own published forms, so that none of that
 * needs a new build of the resident app. Two screens draw those names — the
 * home screen and the drawer — and this suite already exists because those two
 * drifted apart once before, over the placement setting.
 *
 * The failure mode here is the same shape and worse to look at: if the home
 * screen applied a council's relabelling and the drawer did not, a resident
 * would meet "Book an appointment" on the front page and "Concierge" in the
 * menu, which reads as two different features. So both have to consume it, and
 * this is what says so.
 *
 * It also holds the two rules that keep the feature safe, both of them stated
 * at length in residentNav.tsx and neither of them visible from a screen:
 *
 *   A DESTINATION IS NEVER TAKEN FROM THE SERVER. The registry of destinations
 *   lives in this bundle; a server entry carries a module KEY. RootNavigator
 *   explains why — a crafted push destination could once put a resident on a
 *   staff screen — and a menu typed by staff into a database is outside the app
 *   exactly as a push payload is.
 *
 *   A MENU MAY NOT RE-OPEN A DOOR A SWITCH CLOSED. The module filter stays in
 *   front of everything the council's arrangement does.
 */
{
  const navFile = path.join(ROOT, 'apps/mobile/src/navigation/residentNav.tsx');
  const navSrc = code(read(navFile));
  const home = code(homeSrc);
  const header = code(headerSrc);
  const authSrc = code(read(path.join(ROOT, 'apps/mobile/src/auth/AuthContext.tsx')));

  // ---- 1. Both screens read it, and both apply a relabelling --------------
  const homeReads = /useResidentNav\(\)/.test(home) && /moduleOverride\(/.test(home);
  const menuReads = /useResidentNav\(\)/.test(header) && /moduleOverride\(/.test(header);
  if (!homeReads || !menuReads) {
    fail(`Only one of the two places a module appears is applying the council's own wording (home=${homeReads}, menu=${menuReads}). A resident would meet one name on the front page and a different one in the menu, which reads as two different features. Both HomeScreen.tsx and AppHeader.tsx must call useResidentNav() and moduleOverride().`);
  } else {
    pass('Both the home screen and the drawer apply the council’s own label for a built-in module, so the two can never say different names for one thing.');
  }

  // ---- 2. And both draw the council's OWN entries -------------------------
  const homeExtras = /extras\(\s*'home'\s*\)/.test(home);
  const menuExtras = /extras\(\s*'menu'\s*\)/.test(header);
  if (!homeExtras || !menuExtras) {
    fail(`The council's own menu entries are drawn in only one place (home=${homeExtras}, menu=${menuExtras}). An entry ticked for the home screen is ALWAYS in the menu too — that is the contract residentNav.tsx states, and it exists so an entry can never be switched on and reachable from nowhere.`);
  } else {
    pass('A form or link the council adds is drawn in the menu and, when they ticked it, on the home screen — the one subset relationship the feature promises.');
  }

  // ---- 3. The destination registry is this bundle's, and it is complete ---
  const destBlock = navSrc.match(/MODULE_DESTINATIONS[^=]*=\s*\{([\s\S]*?)\n\};/);
  const destKeys = new Set(destBlock ? [...destBlock[1].matchAll(/^\s*([a-z0-9_]+)\s*:/gm)].map((m) => m[1]) : []);
  if (!destKeys.size) {
    fail('Could not read MODULE_DESTINATIONS out of navigation/residentNav.tsx. That map is what stops a destination being taken from the server; a scan that reads nothing from it passes for the wrong reason.');
  } else {
    const unknown = [...destKeys].filter((k) => !settingsKeys.has(k));
    const unrenameable = [...homeRealKeys].filter((k) => !destKeys.has(k));
    if (unknown.length) {
      fail(`navigation/residentNav.tsx can resolve module key(s) the switch catalogue has never heard of: ${unknown.join(', ')}. A key nothing switches is a destination a council can be pointed at and never turn off.`);
    } else if (unrenameable.length) {
      fail(`These modules have a real, working home tile but cannot be renamed or moved by the council, because navigation/residentNav.tsx has no destination for them: ${unrenameable.join(', ')}. A council that can see a tile and cannot rename it is back to needing a new build of the app for a word.`);
    } else {
      pass(`All ${destKeys.size} destinations the council can point an entry at are in this bundle rather than in the server's answer, and every working home tile is one of them.`);
    }
  }

  // ---- 4. Nothing navigable arrives from the server ----------------------
  /* The one screen name residentNav.tsx is allowed to navigate to is the
     dynamic form renderer, which takes a form KEY and asks the server for the
     published definition. Anything else would mean a route from a database. */
  const navigations = [...navSrc.matchAll(/navigate\(\s*'([A-Za-z]+)'/g)].map((m) => m[1]);
  const offRegistry = navigations.filter((n) => n !== 'DynamicScreen');
  if (offRegistry.length) {
    fail(`navigation/residentNav.tsx navigates to ${offRegistry.join(', ')} as well as the dynamic form renderer. A council's menu entry may open a published FORM or a web link and nothing else; any other destination is a route arriving from a database, which is the thing RootNavigator.tsx's allow-list exists to refuse.`);
  } else if (!navigations.includes('DynamicScreen')) {
    fail('navigation/residentNav.tsx no longer opens the dynamic form renderer, so a form a council placed in the menu opens nothing. Or the scan has stopped matching, which passes for the wrong reason.');
  } else {
    pass('A council’s own entry opens the published-form renderer or a web link, and there is no other destination in the file — so no route ever arrives from the server.');
  }

  // ---- 5. A web link opens BESIDE the app, never instead of it ------------
  /* The product owner's own report: a resident tapped a map link, left the
     system and had no way back. A council menu full of links to their own site
     is how that happens to everybody at once. */
  const opensBeside = /_blank/.test(navSrc) && /noopener/.test(navSrc);
  const checksScheme = /\^https\?:/.test(navSrc);
  if (!opensBeside) {
    fail('A council web link in navigation/residentNav.tsx no longer opens in a separate window. On the web build the PWA navigating itself away IS the bug a resident reported as having no way back.');
  } else if (!checksScheme) {
    fail('navigation/residentNav.tsx no longer checks that a council link is http(s) before opening it. The server checks too, but this is the line that would execute it.');
  } else {
    pass('A council web link opens beside the app with noopener, and its scheme is checked at the line that opens it as well as at the server.');
  }

  // ---- 6. A change reaches a resident who never cold-starts the app -------
  /* The half that makes the whole feature real. Both the menu and the module
     switches were read once at launch; a resident who has added the app to
     their home screen — the only way a notification reaches them on an iPhone,
     so the configuration this product pushes people towards — foregrounds it
     instead of launching it. An administrator's change reached nobody. */
  const navForeground = /AppState\.addEventListener\(\s*'change'/.test(navSrc) && /'active'/.test(navSrc);
  const cfgForeground = /AppState\.addEventListener\(\s*'change'/.test(authSrc) && /'active'/.test(authSrc);
  if (!navForeground || !cfgForeground) {
    fail(`Something read once at launch is read once again (menu=${navForeground}, module switches=${cfgForeground}). A resident with the app on their home screen does not cold-start it, so a council's change would reach nobody until each resident happened to sign in again — which is indistinguishable from the change not working.`);
  } else {
    pass('Both the council’s menu and the module switches are re-read when the app comes back to the foreground, so a change lands on the resident’s next look rather than on their next reinstall.');
  }

  // ---- 7. And the arrangement never opens a door the switches closed ------
  if (!/isModuleOn\(r\.key\)\s*&&\s*isModuleIn\(r\.key,\s*'home'\)/.test(home)) {
    fail('The home screen no longer filters on the module switch before applying the council\'s arrangement. An arrangement is presentation and must never make a switched-off module reachable; the endpoints behind one refuse anyway, which is exactly why it must not be offered.');
  } else {
    pass('The module switch is still applied before the council’s arrangement, so a menu entry can never put back a tile a switch took away.');
  }
}

/* ===========================================================================
 * ONE PRODUCT: THE RESIDENT APP SAYS THINGS THE WAY THE STAFF APP DOES
 *
 * Measured, not asserted from taste. db/shot-resident-sweep.mjs opens the built
 * resident app in a browser at a phone viewport, visits every destination in the
 * menu and the first record behind each register, and counts the PROSE on each
 * one: text that is not the label of something you can press, not a heading, and
 * long enough to be a sentence rather than a value. db/shot-sweep.mjs counts it
 * the same way on the staff app, so the two halves are comparable.
 *
 * It found two things, and this section holds both of them shut.
 *
 * 1. NOTIFICATION SETTINGS CARRIED 1,221 CHARACTERS, the most of any resident
 *    screen, for a screen whose content is a column of switches. Two paragraphs
 *    at the top, and then the second of them again once per category, differing
 *    only by the category's own name — which the heading above it already
 *    carried. Six categories meant six near-identical paragraphs, and a reader
 *    comparing two statements of the same thing looks for the difference between
 *    them. That is the same duplicate-sentence defect that was taken out of the
 *    staff app's documents block.
 *
 * 2. THE ONE PARAGRAPH A SCREEN OPENS WITH WAS DRAWN FIVE DIFFERENT WAYS. Five
 *    screens each defined their own `intro` style: `type.body` in the ink
 *    colour, `type.small` in the dim colour, 13/19, 13.5/20, 13/19. Same thing,
 *    five sizes, two colours. The resident app also had no disclosure control at
 *    all, so every explanation it owned was permanently open, while the staff
 *    app has had `Explainer` for several builds.
 * ======================================================================== */
console.log('\n  One product: the resident app says things the way the staff app does');
{
  const UI = path.join(ROOT, 'apps/mobile/src/components/ui.tsx');
  const ui = code(read(UI));
  const SCREENS = path.join(ROOT, 'apps/mobile/src/screens');
  const names = fs.existsSync(SCREENS) ? fs.readdirSync(SCREENS).filter((f) => f.endsWith('.tsx')) : [];
  const sources = new Map(names.map((f) => [f, code(read(path.join(SCREENS, f)))]));

  // ---- 1. The two controls exist, in the kit, not in a screen -------------
  const hasExplainer = /export function Explainer\(/.test(ui);
  const hasLede = /export function Lede\(/.test(ui);
  if (!hasExplainer || !hasLede) {
    fail(`components/ui.tsx is missing ${!hasExplainer ? 'Explainer' : ''}${!hasExplainer && !hasLede ? ' and ' : ''}${!hasLede ? 'Lede' : ''}. These are the resident app's half of a pair: the staff app puts a long explanation behind a named disclosure (apps/web/src/ScreenTabs.tsx, Explainer) and the resident app had no such control, so every explanation it had was always open.`);
  } else {
    pass('The resident kit has both a named disclosure and one opening paragraph, so neither is hand-rolled per screen.');
  }

  // ---- 2. A disclosure NAMES what is inside it ----------------------------
  /* The staff Explainer's own doc comment says: not "More", not "Learn more". A
     disclosure whose contents a reader cannot predict is one they open every
     time or never open at all (WCAG 2.4.6). The rule is worth nothing stated in
     one app and unstated in the other, so it is asserted in both. */
  const vague = [];
  for (const [f, src] of sources) {
    for (const m of src.matchAll(/<Explainer\s+summary=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
      const label = (m[1] || m[2] || '').trim();
      if (/^(more|learn more|read more|details|more info(rmation)?|info|help|expand|show more)\.?$/i.test(label)) vague.push(`${f}: "${label}"`);
    }
  }
  if (vague.length) {
    fail(`A disclosure in the resident app does not name what is inside it: ${vague.join('; ')}. "More" asks a resident to gamble a tap on finding out, which on a council app they do not spend. Name the contents.`);
  } else {
    pass('Every disclosure in the resident app names its own contents rather than saying "More".');
  }

  // ---- 3. No screen draws its own opening paragraph any more --------------
  /* A budget that can only go down. Five screens had their own; the five were
     converted; the floor is zero, because the whole point of the control is
     that the sixth screen does not get to invent a sixth size. */
  const ownIntro = [...sources].filter(([, src]) => /\n\s{2}intro: \{/.test(src)).map(([f]) => f);
  if (ownIntro.length) {
    fail(`${ownIntro.length} resident screen(s) still define their own opening-paragraph style: ${ownIntro.join(', ')}. That is how the same sentence came to be drawn in five sizes and two colours. Use <Lede>.`);
  } else {
    pass('No resident screen defines its own opening-paragraph style, so the sentence a screen opens with is one size everywhere.');
  }

  // ---- 4. The sentence that was repeated is composed once -----------------
  /* Said once at the top of Notification Settings, behind the disclosure that
     names it, rather than once per category. Counted on the whole screens
     directory rather than on the one file, because the next place to say it is
     the next screen. */
  let appearsInApp = 0;
  for (const [, src] of sources) appearsInApp += (src.match(/always appears in this app/g) || []).length;
  if (appearsInApp > 1) {
    fail(`"always appears in this app" is composed ${appearsInApp} times across the resident screens. It was once per notification category, differing only by the category's own name, which the heading above it already carried. One place.`);
  } else {
    pass('The in-app-delivery sentence is composed in one place rather than once per category.');
  }

  // ---- 5. A PRIVACY CONSEQUENCE IS NEVER QUIETER THAN A FIELD HINT -------
  /* The sweep's other find, and the one that matters most of the four. The
     resident app had two sentences about the same act — listing an item on the
     noticeboard publishes your collection address to every resident signed in
     — in two different weights: the board's in the ink colour, the booking
     form's in `hintTight`, the colour and weight used for "Helps the crew know
     what they are collecting". A hint tells a resident how to fill a box in.
     This tells them what strangers will be able to see. The consequence of an
     action cannot be drawn quieter than the instructions for performing it, so
     both are now the one control, and no screen may say it any other way. */
  const hasPrivacyNote = /export function PrivacyNote\(/.test(ui);
  const SAYS_PUBLISHED = /(shows|show) (your|the) collection address/i;
  const loose = [];
  for (const [f, src] of sources) {
    for (const line of src.split('\n')) {
      if (!SAYS_PUBLISHED.test(line)) continue;
      if (/<PrivacyNote>/.test(line)) continue;
      loose.push(`${f}: ${line.trim().slice(0, 70)}`);
    }
  }
  if (!hasPrivacyNote) {
    fail('components/ui.tsx has no PrivacyNote. The two sentences telling a resident that listing an item publishes their address were drawn in two different weights, one of them the weight of a field hint.');
  } else if (loose.length) {
    fail(`A sentence about publishing a resident's address is drawn outside PrivacyNote: ${loose.join('; ')}. Whatever style it is given will be a third weight for the same warning.`);
  } else {
    pass('Every sentence telling a resident their address will be published is drawn by the one control, in the ink colour, with an icon beside it rather than a shade of grey.');
  }

  // ---- 6. And the control that found all of this still exists -------------
  /* The recognition control. Every number in this section came out of a browser
     walk, and a ratchet whose evidence has been deleted is a ratchet nobody can
     re-measure. It must also still COUNT prose, not just open screens: the
     first version of that harness measured document height in an app whose
     document is one viewport tall on every screen, reported every screen in the
     product at exactly 1.0, and read like a clean bill of health. */
  const sweep = path.join(ROOT, 'db/shot-resident-sweep.mjs');
  const sweepSrc = fs.existsSync(sweep) ? read(sweep) : '';
  const measuresProse = /out\.prose\s*=/.test(sweepSrc);
  const measuresScroller = /overflowY === 'auto'/.test(sweepSrc) && /scrollers\+\+/.test(sweepSrc);
  const scansTokens = /Privacyprobe/.test(sweepSrc);
  /* And the fourth thing, added after the first three: the councillor pass. A
     councillor's drawer is a different drawer, the server resolves the flag on
     every request, and until that pass existed every screen behind it went
     unmeasured and unscanned. It is also the pass where a leak is most likely,
     because a councillor screen is the one place in this app whose job is to
     show work that came from other people. */
  const walksCouncillor = /SET is_councillor=true/.test(sweepSrc) && /walkMenu\(extra/.test(sweepSrc);
  /* And that the two API scans are two ROLES rather than one run twice: the
     resident scan must still collect its refusals. Scanned once after the flag
     was set, the sweep reported better coverage and had stopped being a scan of
     what a resident can read. */
  const twoRoles = /scanApi\('a resident'\)/.test(sweepSrc) && /scanApi\('a councillor'\)/.test(sweepSrc);
  if (!sweepSrc) {
    fail('db/shot-resident-sweep.mjs is gone. It is the only thing that measures the resident app in a browser, and every number in this section came out of it.');
  } else if (!measuresProse || !measuresScroller || !scansTokens || !walksCouncillor || !twoRoles) {
    fail(`db/shot-resident-sweep.mjs no longer does one of the five things it exists for (prose=${measuresProse}, scroll container=${measuresScroller}, privacy tokens=${scansTokens}, councillor pass=${walksCouncillor}, both roles scanned=${twoRoles}). Its first version measured document height in an app whose document is one viewport tall on every screen: it reported all seventeen screens at 1.0 and passed.`);
  } else {
    pass('The browser walk that produced these numbers still measures prose, still measures the container each screen actually scrolls, still scans every screen and every endpoint for the other resident\u2019s details as both a resident and a councillor, and still walks the app a second time as a councillor.');
  }
}

/* =============================================================================
 * A DATE A RESIDENT CAN TYPE.
 *
 * The date control was a button that dropped a month calendar down, with no way
 * to type a date at all, and the calendar refused every day before today. Put
 * together, a resident asked for their DATE OF BIRTH on the identity screen
 * could not enter one by any route: the box could not be typed in and every day
 * that could have been their birthday was disabled.
 *
 * Both halves are asserted here, and the parser is RUN rather than read: a
 * regular expression that is only looked at is a regular expression nobody has
 * tested.
 * ===========================================================================*/
{
  const cal = read(path.join(ROOT, 'apps/mobile/src/components/Calendar.tsx'));
  if (!cal) {
    fail('apps/mobile/src/components/Calendar.tsx is gone, and with it every date a resident types.');
  } else {
    if (!/<TextInput/.test(cal) || !/export function parseTypedDate/.test(cal)) {
      fail('The resident date field is no longer a box a date can be typed into. It was a button that dropped a calendar down and nothing else, which is dozens of taps for a date of birth and impossible for one the calendar will not show.');
    } else {
      pass('A resident can TYPE a date as well as pick one, everywhere the app asks for a date.');
    }
    if (!/allowPast\?: boolean/.test(cal) || !/allowPast=\{allowPast\}/.test(cal)) {
      fail('The date field no longer passes allowPast to the calendar, so a historical date (a date of birth, the date on a document) cannot be chosen: every day before today is disabled.');
    } else {
      pass('…and a field that asks for a historical date lets one be given, on the calendar and in the box.');
    }
    /* THE RULE IS THE SAME WHICHEVER WAY THE DATE ARRIVES. A box that accepts
       through the keyboard what the calendar refuses is a validation hole. */
    if (!/!allowPast && parsed < todayStr\(\)/.test(cal)) {
      fail('A typed date is no longer held to the same past-date rule as a chosen one, so the keyboard can enter what the calendar refuses.');
    } else {
      pass('…and a typed date is held to the same rule as a chosen one.');
    }

    /* ---- THE PARSER, RUN --------------------------------------------- */
    const body = cal.slice(cal.indexOf('const MONTH_WORDS'), cal.indexOf('export function DateField'));
    const js = body
      .replace(/: Record<string, number>/g, '')
      .replace(/: string \| null/g, '')
      .replace(/\(y: number\)/g, '(y)')
      .replace(/\(text: string\)/g, '(text)')
      .replace(/y: number, m: number, d: number/g, 'y, m, d')
      .replace(/export function/g, 'function');
    let parse = null;
    try {
      // eslint-disable-next-line no-new-func
      parse = new Function(`const MONTHS = ${JSON.stringify(['January','February','March','April','May','June','July','August','September','October','November','December'])};
        ${js}
        return parseTypedDate;`)();
    } catch (e) {
      fail(`The date parser could not be run: ${e.message}. It is extracted from Calendar.tsx by this suite, so if its shape changed, update the extraction rather than leaving the parser untested.`);
    }
    if (parse) {
      const cases = [
        ['27/10/2026', '2026-10-27'], ['27-10-2026', '2026-10-27'], ['27.10.26', '2026-10-27'],
        ['27102026', '2026-10-27'], ['27 Oct 2026', '2026-10-27'], ['27 October 2026', '2026-10-27'],
        ['2026-10-27', '2026-10-27'], ['3/4/2026', '2026-04-03'], ['1/1/70', '1970-01-01'],
        ['29/02/2024', '2024-02-29'],
        /* AND THE ONES THAT MUST BE REFUSED. A date box that rolls 31 February
           over to 3 March shows a resident a date they did not type, and they
           do not look at it twice. */
        ['31/02/2026', null], ['29/02/2025', null], ['13/13/2026', null], ['rubbish', null], ['', null],
      ];
      const wrong = cases.filter(([inp, want]) => parse(inp) !== want)
        .map(([inp, want]) => `"${inp}" gave ${JSON.stringify(parse(inp))}, expected ${JSON.stringify(want)}`);
      if (wrong.length) {
        fail(`The date parser reads ${wrong.length} of ${cases.length} shapes wrongly: ${wrong.join('; ')}`);
      } else {
        pass(`…and it reads the ${cases.length} shapes a person actually types, day first, and refuses a date that does not exist rather than rolling it over.`);
      }
    }
    /* THE HISTORICAL FIELDS ACTUALLY PASS IT, because a prop nobody uses is
       not a fix. */
    const parkingScreen = read(path.join(ROOT, 'apps/mobile/src/screens/ParkingPermitScreen.tsx'));
    const dobOk = /Date of birth[^>]*allowPast/.test(parkingScreen.replace(/\n/g, ' '));
    if (!dobOk) {
      fail('The date-of-birth field on the identity screen no longer allows a past date, which makes it impossible to answer.');
    } else {
      pass('…and the date-of-birth field is one of them.');
    }
  }
}

console.log(failures ? `\n❗  ${failures} issue(s) found — see above.` : '\n✅  Resident-app module parity check passed.');
process.exit(failures ? 1 : 0);
