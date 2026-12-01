/* =============================================================================
 * LGERP self-test, THE MENU TELLS THE TRUTH ABOUT WHAT IT OPENS.
 *
 * ============================ WHY THIS SUITE EXISTS ==========================
 *
 * The release gate runs 76 suites and six of them read apps/web/src at all, each
 * for a narrow string check. Nothing anywhere asserted the properties that decide
 * whether a staff member can actually do their job:
 *
 *   • that a menu entry is offered on the permission its screen's endpoints
 *     actually require, rather than on one that merely sounds related;
 *   • that every tab a workspace declares is reachable from the menu;
 *   • that every permission string the web gates on is one the API enforces;
 *   • that every screen the menu opens has an <h1>, including when it REFUSES;
 *   • that the go-live checklist's "Fix this" buttons are permission-checked;
 *   • that the role editor can express every permission the API enforces.
 *
 * Every one of those was broken, and every break was invisible to a green gate
 * because none of them is a server behaviour. What they have in common is that
 * the failure lands on ONE person, the officer whose role does not happen to be
 * System Administrator, and looks to them like the product being broken:
 *
 *   1. THE GO-LIVE CHECKLIST'S "FIX THIS" BUTTONS IGNORED PERMISSIONS. Signed in
 *      as the role the migration wizard exists for (finance.view + migration.run,
 *      the cutover officer db/offsectest.js builds), the readiness endpoint
 *      answered with 13 loud items, all 13 carrying a fixHref, and pressing the
 *      button on eight of them landed on a screen whose every request answered
 *      403. One of them, Encryption & Storage, landed on a COMPLETELY BLANK
 *      PAGE, because that screen was written `nav === 'encryption' &&
 *      can('admin.users') && <EncryptionAtRest/>` and so rendered nothing at all
 *      without the permission. The comment above the code claimed it was "gated
 *      on admin.users, the same permission as the nav entry". It was not.
 *
 *   2. FIVE CONFIGURATION SCREENS WERE ON THE WRONG MODULE. Number Formats,
 *      Property Attributes, Document Templates, GIS Integration and Council
 *      Details are offered under Administration on `admin.config`, but every
 *      request they make goes to a controller carrying @PermModule('property').
 *      With admin.config and nothing else, all of them answered 403 "property.view
 *      required", the menu offered a screen and the screen then told the officer
 *      they needed a permission the menu had never heard of. The same was true of
 *      all eight "Configure Fields" entries.
 *
 *   3. COUNCIL MEETINGS WAS UNREACHABLE FOR ANY ROLE A COUNCIL CREATES. The role
 *      editor's module list had no governance entry, so eight governance
 *      permissions had no control anywhere in the product. All twelve shipped
 *      roles are is_system and the editor hides Edit for those, so the only way
 *      to grant the module was to assign a seeded governance role verbatim, and
 *      those carry no property, customer or rates access at all.
 *
 *   4. `property.import` GRANTED NOTHING. The role editor offered it as a tick and
 *      the Import Titles menu entry was shown for it, while the API enforces
 *      property.edit on those routes and checks property.import nowhere. It was
 *      the one string of the 68 the web gated on that the server never read.
 *
 *   5. PROCUREMENT DECLARED SEVEN TABS AND THE MENU LISTED SIX. Procurement
 *      Settings, the s55 tender threshold and the delegation limits, was
 *      reachable only by opening Procurement and noticing the tab strip inside.
 *      It is the one hand-written nav list in the app that had drifted from its
 *      workspace.
 *
 * ==================== WHAT IS ASSERTED, AND WHY IT IS SAFE ===================
 *
 * Source analysis: no database, no server, so it runs in a second and fails at
 * test time rather than in a council's support queue. Where a permission is
 * asserted it is READ FROM THE CONTROLLER rather than written into this file, so
 * a controller that changes module fails this suite instead of silently making
 * the menu wrong again. Where a list of screens is needed it is NAMED rather than
 * discovered: a discovery-based check that finds nothing passes silently, which
 * is the failure mode that lets a suite like this rot.
 *
 * Run with:  node staffnavtest.js
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps/web/src');
const API = path.join(ROOT, 'apps/api/src');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

/** Every .ts/.tsx under a directory, so a file added tomorrow is covered. */
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(p, out); }
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

/**
 * COMMENTS COME OUT BEFORE ANYTHING BELOW IS MEASURED, and the stripper that does
 * it now lives in exactly ONE place: db/stripcomments.js. That matters more than
 * it looks. The fixes this suite guards are heavily commented, and those comments
 * QUOTE the broken code they replaced ("it used to read `nav === 'x' &&
 * can('p') && <Screen/>`"), so a parser that read comments would find the defect
 * it is meant to catch written out in prose and fail for ever.
 *
 * It used to be two regular expressions that knew nothing about string literals,
 * so a comment opener INSIDE a string opened a comment as far as they were
 * concerned. `accept="image/*"` on a file picker is a comment opener; in the staff
 * app that happened five times and hid 92 lines of photo and attachment upload
 * source from every check in this file, along with four real accessibility
 * defects. The copy here was rewritten as a lexer; ten more copies of the broken
 * version were still shipping numbers in db/residentmoduletest.js beside it,
 * which is the whole argument for one capability living in one place. The lexer,
 * what it handles, its two deliberate non-goals, why it fails loudly rather than
 * guessing, and what the hole cost in both apps are all documented at the top of
 * db/stripcomments.js.
 */
const { code, codeKeepingLines, CASES, selfTestProblems, throwsLoudly } = require('./stripcomments.js');

console.log('LGERP self-test, the menu tells the truth about what it opens\n');

// ---------------------------------------------------------------------------
section('0. THE COMMENT STRIPPER IS NOT FOOLED BY A COMMENT MARKER IN A STRING');
// ---------------------------------------------------------------------------
/* EVERY NUMBER BELOW THIS LINE IS MEASURED OVER code()'s OUTPUT, so a stripper
   that quietly removes source removes it from all of them at once, and the
   budgets then report a smaller product than the one that ships. That is what
   happened for months: five `accept="image/*"` strings opened comments that
   never closed until the next real one, and 92 lines of five files, every one of
   them a photo or attachment upload path, were invisible to this whole suite.

   So the property is asserted rather than trusted, and it is asserted in the two
   directions that can go wrong. First on the synthetic cases, which is how a
   future change to the stripper is caught even if the app happens to hold no
   example that day. Those cases now live in db/stripcomments.js beside the lexer
   and cover the RESIDENT app's constructs as well as this app's, and both
   source-reading suites run the same set, so a fix to one can no longer leave the
   other behind — which is exactly the failure this whole pass was cleaning up.
   Then on the five real sites, by name, because a synthetic test passes perfectly
   well against a stripper that has been broken for this codebase in some way
   nobody thought to write down: each of the five names a declaration that lives
   INSIDE the region that used to be swallowed, so the assertion cannot pass
   unless the region is genuinely being read. Delete the region and the assertion
   fails, which is the "cannot pass vacuously" rule this file uses everywhere
   else.
   TO SEE IT FAIL, put back what this file used to do: one `replace` that struck
   out everything between a block-comment opener and the next closer, and a second
   that struck out everything from a line-comment opener to the end of its line,
   neither of them knowing that a string exists. Several of the cases go red at
   once. (That pair cannot be quoted here, because writing the second one out
   inside a comment would end this comment.) */
{
  const problems = selfTestProblems();
  ok('the shared stripper strips comments without being fooled by a comment marker inside a string, a template '
    + 'literal or a regular expression, and without reading an apostrophe in prose as a quote',
    problems.length === 0,
    problems.length ? problems.join(' | ')
      : `${CASES.length} cases, staff-app and resident-app shapes, through both of the stripper's variants`);

  /* It has to FAIL LOUDLY rather than guess, because the damage the old one did
     was silent. Two things throw: a marker that opened and never closed, and a
     marker inside something that looks like a string but sits where JavaScript
     does not expect a value, which is where JSX prose lives. */
  ok('…and it throws rather than guessing when it meets something it cannot read: an unterminated block comment, '
    + 'and a comment marker inside quotes that sit where prose sits rather than where a value goes',
    throwsLoudly('const a = 1; /* opened and never closed\nconst b = 2;')
      && throwsLoudly('<p>a "quoted /* aside" in prose</p>')
      && !throwsLoudly('<input accept="image/*" />'),
    'both throw, and the real accept attribute does not');

  /* THE FIVE REAL SITES, each named by something that only exists INSIDE the
     region the old stripper swallowed. Every one is a photo or attachment upload
     path: `accept="image/*"` is what opened the fake comment, so the blind spot
     landed on exactly the screens that take a resident's photograph. */
  const hidden = [
    ['ServiceRequestsWorkspace.tsx', 'function IntakeFields', 'the council\'s own mandatory intake questions'],
    ['WasteWorkspace.tsx', 'function WasteActivity', 'a booking\'s comments and communications log'],
    ['WasteWorkspace.tsx', 'Preview of the photo you selected', 'the iWasteless photo picker'],
    ['VenueWorkspace.tsx', '<VenueDeleteBlock', 'the venue photo picker and the delete block'],
    ['Attachments.tsx', 'export type StagedDoc', 'the staged-document type'],
  ];
  const blind = [];
  for (const [file, needle, what] of hidden) {
    const src = read(path.join(WEB, file));
    if (!src.includes(needle)) { blind.push(`${file}: "${needle}" is no longer in the file at all, so this check has stopped proving anything — find what it was renamed to`); continue; }
    if (!code(src).includes(needle)) blind.push(`${file}: ${what} (${needle}) is invisible to every check in this file`);
  }
  ok('The five regions the old stripper swallowed are all read now, and every one of them is a photo or attachment '
    + 'upload path: Service Requests, Waste twice, Venue and Attachments',
    blind.length === 0, blind.length ? blind.join(' | ') : '92 lines across 5 files, all visible');
}


const APP_SRC = read(path.join(WEB, 'App.tsx'));
const APP = code(APP_SRC);
const USERADMIN_SRC = read(path.join(WEB, 'UserAdmin.tsx'));
const USERADMIN = code(USERADMIN_SRC);
ok('App.tsx and UserAdmin.tsx are readable', APP.length > 10000 && USERADMIN.length > 5000,
  `${APP.length} + ${USERADMIN.length} bytes of code`);

// ---------------------------------------------------------------------------
section('1. THE PERMISSION VOCABULARY THE API ACTUALLY ENFORCES');
// ---------------------------------------------------------------------------
/* Two sources, both read from the server's own source rather than listed here:
 *   • every explicit @RequirePermission('x.y');
 *   • every @PermModule('mod'), which AuthGuard derives into <mod>.view for reads,
 *     <mod>.edit for ordinary writes and <mod>.delete for DELETE (auth.guard.ts).
 * Anything outside this set is a permission the client can gate on and the server
 * will never check, which is exactly what `property.import` was. */
const API_FILES = walk(API);
const API_EXPLICIT = new Set();
const API_MODULES = new Set();
/** Controller file → the module tag on it, for the nav/controller checks below. */
const CONTROLLER_MODULE = new Map();
for (const f of API_FILES) {
  const s = code(read(f));
  for (const m of s.matchAll(/RequirePermission\('([a-zA-Z][\w.]*)'\)/g)) API_EXPLICIT.add(m[1]);
  const mod = s.match(/PermModule\('([a-zA-Z]+)'\)/);
  if (mod) { API_MODULES.add(mod[1]); if (/\.controller\.ts$/.test(f)) CONTROLLER_MODULE.set(rel(f), mod[1]); }
  /* @PermScope('x') (migration 0328): the module switch stays the @PermModule
     one, and the guard derives the view / edit / delete permission from x
     instead (receivables on the debtors screens, approvals on the inbox). */
  const scope = s.match(/PermScope\('([a-zA-Z]+)'\)/);
  if (scope) API_MODULES.add(scope[1]);
}
const API_PERMS = new Set(API_EXPLICIT);
for (const m of API_MODULES) for (const t of ['view', 'edit', 'delete']) API_PERMS.add(`${m}.${t}`);

ok('the API tags controllers with permission modules', API_MODULES.size >= 18, `${API_MODULES.size} modules`);
ok('…and gates routes explicitly as well', API_EXPLICIT.size >= 35, `${API_EXPLICIT.size} explicit permissions`);
ok('…and AuthGuard derives view / edit / delete from the module tag, which is what the set above assumes',
  /tier\s*=\s*method === 'DELETE' \? 'delete'/.test(code(read(path.join(API, 'auth/auth.guard.ts')))));

// ---------------------------------------------------------------------------
section('2. EVERY PERMISSION THE STAFF APP GATES ON IS ONE THE API ENFORCES');
// ---------------------------------------------------------------------------
/* Finding 4 above. A `can('x')` the server never checks is a promise the product
 * cannot keep: the tick grants access to a menu item and to nothing behind it. */
const WEB_FILES = walk(WEB);
const webGates = new Map();   // permission -> files that gate on it
for (const f of WEB_FILES) {
  for (const m of code(read(f)).matchAll(/\bcan\('([a-z][\w]*\.[\w]+)'\)/g)) {
    if (!webGates.has(m[1])) webGates.set(m[1], []);
    if (!webGates.get(m[1]).includes(rel(f))) webGates.get(m[1]).push(rel(f));
  }
}
// admin.* is the platform's own tier and is enforced in the guard by name rather
// than through a module tag, so it is legitimately outside the derived set.
const ADMIN_TIER = new Set(['admin.users', 'admin.config', 'admin.health']);
const dead = [...webGates.keys()].filter((p) => !API_PERMS.has(p) && !ADMIN_TIER.has(p));
ok('no screen gates on a permission the API never checks',
  dead.length === 0,
  dead.length ? dead.map((p) => `${p} (${webGates.get(p).join(', ')})`).join('; ') : `${webGates.size} permissions checked`);
ok('…and the three admin tier permissions are enforced by name in the guard',
  [...ADMIN_TIER].every((p) => API_EXPLICIT.has(p)),
  [...ADMIN_TIER].filter((p) => !API_EXPLICIT.has(p)).join(', ') || 'admin.users, admin.config, admin.health');
ok('`property.import` is gone: it was the one gate the server never read',
  !webGates.has('property.import') && !API_PERMS.has('property.import'),
  webGates.has('property.import') ? webGates.get('property.import').join(', ') : '');

// ---------------------------------------------------------------------------
section('3. THE ROLE EDITOR CAN EXPRESS EVERY PERMISSION THE API ENFORCES');
// ---------------------------------------------------------------------------
/* Finding 3 above. A permission with no control in Administration → Users &
 * Roles can only be granted by assigning a SHIPPED role that happens to carry it,
 * and every shipped role is is_system, which the editor will not let a council
 * change. So a module missing from this list is a module a council cannot give
 * anybody, which is what happened to the whole of Council Meetings. */
const modBlock = (USERADMIN.split('const MODULES: ModuleDef[] = [')[1] || '').split('\n];')[0];
const editorKeys = [...modBlock.matchAll(/\{\s*key:\s*'([a-z]+)'/g)].map((m) => m[1]);
const editorExtras = [...modBlock.matchAll(/\['([a-z][\w]*\.[\w]+)',/g)].map((m) => m[1]);
const editorGrants = [...modBlock.matchAll(/adminGrants:\s*\[([^\]]*)\]/g)]
  .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
const EDITOR = new Set([...ADMIN_TIER, ...editorExtras, ...editorGrants]);
for (const k of editorKeys) { for (const t of ['view', 'edit', 'delete']) EDITOR.add(`${k}.${t}`); EDITOR.add(`${k}.*`); }

const missingModules = [...API_MODULES].filter((m) => !editorKeys.includes(m)).sort();
ok('every permission module the API tags a controller with has a row in the role editor',
  missingModules.length === 0, missingModules.join(', ') || `${editorKeys.length} modules offered`);
const ungrantable = [...API_PERMS].filter((p) => !EDITOR.has(p)).sort();
ok('…and no permission the API enforces is ungrantable from that editor',
  ungrantable.length === 0, ungrantable.join(', ') || `${API_PERMS.size} permissions all expressible`);
ok('the governance module is there by name, with the acts that are not simply "edit"',
  /key:\s*'governance'/.test(modBlock)
  && ['governance.review', 'governance.authorise', 'governance.meeting', 'governance.publish',
      'governance.lateitem', 'governance.confidential'].every((p) => editorExtras.includes(p)));
ok('saving a role still preserves permissions the editor does not model, so nothing is stripped on upgrade',
  /leftover/.test(USERADMIN) && /new Set<string>\(editingRole\.leftover \|\| \[\]\)/.test(USERADMIN));

// ---------------------------------------------------------------------------
section('4. EVERY "FIX THIS" TARGET ON THE GO-LIVE CHECKLIST IS PERMISSION-CHECKED');
// ---------------------------------------------------------------------------
/* Finding 1 above. The checklist hands back hash paths; App.tsx maps them onto
 * navigation. A target that maps to a screen the signed-in person may not open
 * must resolve to null, because MigrationReadiness.LoudItem draws no button for
 * null, which is what it already does for a target this build has no screen for,
 * and for exactly the same reason. */
const fixBlock = (APP.match(/const resolveFix[\s\S]*?\n  \};/) || [''])[0];
ok('resolveFix is still where a hash target becomes navigation',
  fixBlock.length > 200 && /switch \(href\)/.test(fixBlock),
  fixBlock.length ? '' : 'resolveFix not found in App.tsx');
/* Every case must go through `gate(perms, …)`. A `return () => …` straight out of
 * a case is the defect this section exists for, so it is counted, not assumed. */
const fixEntries = [...fixBlock.matchAll(/case\s*'(#\/[^']+)':\s*return gate\(\[([^\]]*)\]/g)]
  .map((m) => ({ href: m[1], perms: [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]) }));
const caseCount = (fixBlock.match(/case\s*'#\//g) || []).length;
ok('…and every target it knows goes through the permission gate, carrying at least one permission',
  fixEntries.length > 0 && fixEntries.length === caseCount && fixEntries.every((e) => e.perms.length > 0),
  `${fixEntries.length} of ${caseCount} targets gated`);
const fixUnknown = fixEntries.flatMap((e) => e.perms).filter((p) => !API_PERMS.has(p) && !ADMIN_TIER.has(p));
ok('…and every one of those permissions is one the API enforces',
  fixUnknown.length === 0, [...new Set(fixUnknown)].join(', ') || `${fixEntries.length} targets checked`);
ok('…and the gate hands back null rather than navigation when one of them is missing',
  /const gate = \(perms: string\[\], go: \(\) => void\) => \(perms\.every\(\(p\) => can\(p\)\) \? go : null\);/.test(APP));
ok('…and LoudItem still draws no button when resolveFix returns null',
  /const fix = item\.fixHref && resolveFix \? resolveFix\(item\.fixHref\) : null;/.test(code(read(path.join(WEB, 'MigrationReadiness.tsx'))))
  && /\{fix && \(/.test(code(read(path.join(WEB, 'MigrationReadiness.tsx')))));
/* The four targets the reproduction landed on a 403 or a blank page. Named, so
 * that dropping the permission off any one of them fails here by name. */
for (const [href, perm] of [['#/admin/users', 'admin.users'], ['#/admin/encryption', 'admin.users'],
  ['#/sr/settings', 'requests.admin'], ['#/rates', 'rates.view'], ['#/org', 'people.view']]) {
  const e = fixEntries.find((x) => x.href === href);
  ok(`${href} is offered only to somebody holding ${perm}`, !!e && e.perms.includes(perm),
    e ? e.perms.join(' + ') : 'target missing');
}

// ---------------------------------------------------------------------------
section('5. A NAV ENTRY IS GATED ON THE MODULE ITS SCREEN\'S ENDPOINTS BELONG TO');
// ---------------------------------------------------------------------------
/* Finding 2 above. Each row names the controller the screen talks to; the
 * permission is then READ FROM THAT CONTROLLER's @PermModule rather than written
 * here, so a controller that changes module fails this suite rather than quietly
 * making the menu wrong again. */
/** The gate on a single menu entry: the `...(COND ? [` it sits inside. */
function gateFor(key) {
  const at = APP.indexOf(`key: '${key}'`);
  if (at < 0) return null;
  const before = APP.slice(0, at);
  const open = before.lastIndexOf('...(');
  if (open < 0) return null;
  const cond = APP.slice(open + 4, APP.indexOf('? [', open));
  return cond;
}
/** Resolve named gates (`canConfigureProperty` and friends) down to the can()
 *  strings behind them, following one name to another until nothing new is
 *  added, a gate defined in terms of another gate is still a gate. */
function permsIn(cond) {
  if (cond == null) return null;
  let text = cond;
  const seen = new Set();
  for (let i = 0; i < 8; i++) {
    const ids = [...text.matchAll(/\b(can[A-Z]\w*)\b/g)].map((m) => m[1]).filter((id) => !seen.has(id));
    if (!ids.length) break;
    for (const id of ids) {
      seen.add(id);
      const def = APP.match(new RegExp(`const ${id} = ([^;]+);`));
      if (def) text += ' ' + def[1];
    }
  }
  return [...text.matchAll(/can\('([\w.]+)'\)/g)].map((m) => m[1]);
}
const CONFIG_SCREENS = [
  ['numbering', 'Number Formats', 'apps/api/src/metadata/metadata.controller.ts', 'view'],
  ['attributes', 'Property Attributes', 'apps/api/src/metadata/metadata.controller.ts', 'view'],
  ['doctemplates', 'Document Templates', 'apps/api/src/documents/documents.controller.ts', 'view'],
  ['gis', 'GIS Integration', 'apps/api/src/gis/gis.controller.ts', 'view'],
];
/* Build 60 (Changes v20): Council Details is the Location defaults of Council Identity.
 * Its fields are editable there only on admin.config AND property.edit, the pair the
 * config controller's property-defaults route derives. */
ok('Council Identity edits the location defaults only on admin.config AND property.edit',
  /canDefaults=\{can\('admin\.config'\) && can\('property\.edit'\)\}/.test(APP) && !/key: 'council', label: 'Council Details'/.test(APP));
for (const [key, label, ctrl, tier] of CONFIG_SCREENS) {
  const perms = permsIn(gateFor(key));
  const mod = key === 'council' ? 'property' : CONTROLLER_MODULE.get(ctrl);
  const needed = `${mod}.${tier}`;
  ok(`${label} is offered on admin.config AND ${needed}, the permission ${ctrl.split('/').pop()} derives`,
    !!perms && perms.includes('admin.config') && perms.includes(needed),
    perms ? perms.join(' + ') : 'menu entry not found');
}
ok('Council Details really is enforced on property.edit by the config controller',
  /RequirePermission\('property\.edit'\)\s*@Patch\('property-defaults'\)/
    .test(code(read(path.join(ROOT, 'apps/api/src/config/config.controller.ts'))).replace(/\s+/g, ' ')
      .replace(/@RequirePermission/g, 'RequirePermission').replace(/ @/g, ' @')));
/* All eight Configure Fields entries. The designer READS the entity's fields from
 * a @PermModule('property') controller and WRITES them under an explicit
 * admin.config, so it needs both, and property.VIEW rather than property.edit
 * because nothing it posts is gated on property.edit. */
const FIELD_ENTRIES = ['property:fields', 'customers:fields', 'rates:fields', 'plan:fields',
  'permits:fields', 'assets:fields', 'streets:fields', 'suburbs:fields'];
const badFields = FIELD_ENTRIES.filter((k) => {
  const p = permsIn(gateFor(k));
  return !p || !p.includes('admin.config') || !p.includes('property.view');
});
ok('all eight "Configure Fields" entries are gated on admin.config AND property.view',
  badFields.length === 0, badFields.join(', ') || FIELD_ENTRIES.length + ' entries checked');
ok('…and that pair is what the metadata controller asks for: the field list derives property.view, the writes carry admin.config',
  CONTROLLER_MODULE.get('apps/api/src/metadata/metadata.controller.ts') === 'property'
  && /RequirePermission\('admin\.config'\)/.test(code(read(path.join(API, 'metadata/metadata.controller.ts')))));
ok('Import Titles is offered on property.edit, which is what the API enforces, and not on the dead property.import',
  (permsIn(gateFor('property:import')) || []).join() === 'property.edit',
  (permsIn(gateFor('property:import')) || ['entry missing']).join(' + '));

// ---------------------------------------------------------------------------
section('6. EVERY TAB A WORKSPACE DECLARES IS REACHABLE FROM THE MENU');
// ---------------------------------------------------------------------------
/* Finding 5 above. Most groups map over the workspace's own exported TABS array,
 * so they cannot drift; the four that write their items out by hand can, and one
 * of them had. Both directions are asserted, a menu entry for a tab that does
 * not exist is the same defect seen from the other side. */
const navKeys = new Set([...APP.matchAll(/key:\s*'([a-z]+):([\w-]+)'/g)].map((m) => `${m[1]}:${m[2]}`));
const HANDWRITTEN = [
  ['procurement', 'ProcurementWorkspace.tsx', /const TABS = \[([\s\S]*?)\];/, 'pairs'],
  ['fees', 'FeesWorkspace.tsx', /\{\[\['catalogue'([\s\S]*?)\]\]\.map/, 'pairs'],
  ['range', 'RangeWorkspace.tsx', /const RANGE_TABS = \[([\s\S]*?)\];/, 'objects'],
];
for (const [prefix, file, re, shape] of HANDWRITTEN) {
  const src = code(read(path.join(WEB, file)));
  const block = (src.match(re) || [])[0] || '';
  const declared = shape === 'pairs'
    ? [...block.matchAll(/\['([\w-]+)',/g)].map((m) => m[1])
    : [...block.matchAll(/key:\s*'([\w-]+)'/g)].map((m) => m[1]);
  const missing = declared.filter((k) => !navKeys.has(`${prefix}:${k}`));
  ok(`${file} declares ${declared.length} tabs and the menu offers every one of them`,
    declared.length > 0 && missing.length === 0,
    missing.length ? 'missing from the menu: ' + missing.join(', ') : declared.join(', '));
  const offered = [...navKeys].filter((k) => k.startsWith(prefix + ':')).map((k) => k.slice(prefix.length + 1));
  const phantom = offered.filter((k) => !declared.includes(k));
  ok(`…and the menu offers no ${prefix} tab the workspace does not render`,
    phantom.length === 0, phantom.join(', ') || `${offered.length} entries checked`);
}
ok('Procurement Settings is on the menu, the s55 tender threshold and the delegation limits live on it',
  navKeys.has('procurement:settings'));
/* The groups that map over their workspace's exported list. Asserting the SPREAD
 * is the point: it is what makes those groups incapable of the drift above, and a
 * future hand-written copy of one of them is caught here. */
const SPREAD_GROUPS = ['RATES_TABS', 'FINANCE_TABS', 'AR_TABS', 'AP_TABS', 'ASSET_TABS', 'PEOPLE_TABS',
  'SR_TABS', 'CR_TABS', 'SR_STAT_TABS', 'PLAN_TABS', 'CONTRIB_TABS', 'PERMIT_TABS', 'PARKING_TABS', 'WASTE_TABS',
  'VENUE_TABS', 'KB_TABS', 'COMMUNITY_TABS', 'GOVERNANCE_TABS', 'NOTIFICATION_TABS', 'APPOINTMENT_TABS'];
const notSpread = SPREAD_GROUPS.filter((n) => !new RegExp(`\\.\\.\\.${n}\\.map\\(`).test(APP));
ok('every other tabbed module still builds its menu from the workspace\'s own tab list',
  notSpread.length === 0, notSpread.join(', ') || `${SPREAD_GROUPS.length} groups checked`);

// ---------------------------------------------------------------------------
section('7. EVERY SCREEN THE MENU OPENS HAS AN h1, INCLUDING WHEN IT REFUSES');
// ---------------------------------------------------------------------------
/* a11y.ts mirrors `main h1` into <title> and returns early when there is none, so
 * a screen with no heading leaves the browser tab, the window list and the first
 * thing a screen reader announces after a navigation all saying the PREVIOUS
 * screen's name. WCAG 2.4.2 is Level A, and 1.3.1 asks for the heading itself.
 *
 * A screen gets its <h1> one of three ways, all of which end at the same element:
 * ScreenTitleBar directly, PageShell (which renders a ScreenTitleBar), or a
 * literal <h1>. So both of those are asserted first, if ScreenTitleBar stopped
 * rendering an <h1>, every row below would be passing on a false premise. */
const CHROME = code(read(path.join(WEB, 'ScreenChrome.tsx')));
ok('ScreenTitleBar renders the screen title as an <h1>', /<h1[^>]*>\{title\}<\/h1>/.test(CHROME));
ok('…and PageShell renders a ScreenTitleBar, so a screen wrapped in it has one too',
  /function PageShell[\s\S]{0,900}?<ScreenTitleBar/.test(CHROME));
ok('…and a11y.ts still mirrors that heading into the document title',
  /document\.querySelector\('main h1'\)/.test(code(read(path.join(WEB, 'a11y.ts')))));

/** The component App.tsx renders for each `nav === 'x'` branch, with comments
 *  stripped so the prose in this repo cannot be mistaken for code. */
const screenComponents = new Map();
for (const m of APP.matchAll(/nav === '([a-z]+)'\s*&&(?:[^<]{0,400}?)<([A-Z][A-Za-z]*)/g)) {
  if (!screenComponents.has(m[1])) screenComponents.set(m[1], new Set());
  screenComponents.get(m[1]).add(m[2]);
}
ok('App.tsx routes every menu destination to a component', screenComponents.size >= 55,
  `${screenComponents.size} nav destinations`);
/** Where a component named in `from` is imported from, as a file path. */
const importPath = (from, name) => {
  const m = from.match(new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '\\./([\\w.-]+)'`));
  return m && fs.existsSync(path.join(WEB, m[1] + '.tsx')) ? path.join(WEB, m[1] + '.tsx') : null;
};
const hasHeading = (src) => /ScreenTitleBar|PageShell|<h1/.test(src);
/* A screen may draw its own chrome or hand the whole page to one component that
 * does, Search Customers is `<CustomerScreen>` wrapping `<EntityGrid>`, and the
 * EntityGrid is what carries the title bar. So one level of delegation counts,
 * and a nav destination that renders several components (Knowledge Base draws the
 * workspace AND a favourites rail) needs the heading from only one of them. */
function providesHeading(file, depth = 0) {
  const s = code(read(file));
  if (hasHeading(s)) return true;
  if (depth >= 1) return false;
  for (const m of s.matchAll(/<([A-Z][A-Za-z]*)[\s/>]/g)) {
    const child = importPath(s, m[1]);
    if (child && providesHeading(child, depth + 1)) return true;
  }
  return false;
}
const headless = [];
for (const [nav, comps] of screenComponents) {
  const files = [...comps].filter((c) => c !== 'NoAccess').map((c) => importPath(APP, c)).filter(Boolean);
  if (!files.length) continue;                      // rendered by something defined in App.tsx itself
  if (!files.some((f) => providesHeading(f))) headless.push(`${nav} → ${files.map((f) => path.basename(f)).join(' + ')}`);
}
ok('every screen the menu opens renders a heading, its own or one it delegates to',
  headless.length === 0,
  headless.length
    ? headless.join('; ') + ' , each of these needs a ScreenTitleBar (or its top <h2> promoted to <h1>)'
    : `${screenComponents.size} nav destinations checked`);

/* THE SEVEN SCREENS THAT USED TO RENDER LITERALLY NOTHING. Each was written
 * `{nav === 'x' && can('p') && <Screen/>}`, so without the permission React
 * rendered `false` and the main area was empty: no heading, no message, and the
 * tab still saying the last screen's name. They are NAMED because a discovery
 * check for "screens that render nothing" has no way to know what it missed. */
const NO_ACCESS_SCREENS = [
  ['disposalruns', 'disposal.view'], ['privacy', 'privacy.view'], ['systemhealth', 'admin.health'],
  ['recordsexport', 'migration.run'], ['edrmsdrop', 'disposal.view'], ['encryption', 'admin.users'],
  ['pushcredentials', 'notifications.view'],
];
for (const [nav, perm] of NO_ACCESS_SCREENS) {
  const branch = new RegExp(`nav === '${nav}' && !\\(?[^\\n]{0,160}?<NoAccess`);
  ok(`${nav} shows a named refusal rather than a blank page`, branch.test(APP.replace(/\s+/g, ' ')),
    branch.test(APP.replace(/\s+/g, ' ')) ? '' : 'no NoAccess branch');
  const uses = (screenComponents.get(nav) || new Set());
  ok(`…and it still names ${perm} so the officer knows what to ask for`,
    uses.has('NoAccess') && new RegExp(`permission="[^"]*${perm.replace('.', '\\.')}`).test(APP));
}
ok('NoAccess itself renders a ScreenTitleBar, so the refusal carries the <h1> the blank page did not',
  /function NoAccess[\s\S]{0,700}?<ScreenTitleBar/.test(APP));

// ---------------------------------------------------------------------------
section('8. THERE IS ONE TABLE OF MODULE NAMES, AND A FOURTH LIST CANNOT BE STARTED');
// ---------------------------------------------------------------------------
/* A census of all 157 staff screens found ONE cause behind four findings: this
 * app held THREE independent lists of its own module names.
 *
 *   the MENU's       — a hand-written label per section in App.tsx;
 *   the BREADCRUMB's — `moduleHeader(label, tab)` took the module as a FREE
 *                      STRING, typed out again by each of ~80 screens;
 *   the ROUTER's     — the `openModule(label)` switch that decides what a
 *                      breadcrumb segment DOES when it is pressed.
 *
 * They had drifted, in both of the ways three lists can:
 *
 *   • FOURTEEN BREADCRUMB SEGMENTS WERE LIVE LINKS TO MODULE NAMES THE ROUTER
 *     HAD NEVER HEARD OF — Payroll, Salary, Recruitment, HR Forms, WHS, Time,
 *     Rostering, Records, Privacy & Erasure, Form Builder, Forms, Query Builder,
 *     Reports, My Workspace. `openModule` ends `default: return onNav('home')`,
 *     so pressing one discarded whatever the officer had open and dropped them
 *     on the Home dashboards, from a screen where the breadcrumb is often the
 *     shortest way back out.
 *   • NINE MENU LABELS DID NOT MATCH THE HEADING ON THE SCREEN THEY OPENED.
 *     "Users & Roles" opened "System Users", "Disposal & Holds" opened
 *     "Disposal", "Search Properties" opened "Property" in the singular beside
 *     Customers, Streets and Suburbs in the plural.
 *
 * apps/web/src/Modules.ts is now the one table. What is asserted here is the
 * PROPERTY that makes a fourth list impossible rather than the contents of the
 * table: that the breadcrumb resolves through it, that the menu's labels are
 * read from it rather than written out again, and that every module name a
 * screen actually passes is a row in it WITH somewhere to go. */
const MODULES_SRC = read(path.join(WEB, 'Modules.ts'));
const MODS = code(MODULES_SRC);
ok('apps/web/src/Modules.ts holds the table', MODS.length > 2000 && /export const MODULES = \[/.test(MODS),
  `${MODS.length} bytes of code`);

/** The rows, read by matching braces rather than by line shape, so a row that is
 *  reformatted or gains a field is still read. */
function moduleRows(src) {
  const start = src.indexOf('export const MODULES = [');
  if (start < 0) return [];
  const open = src.indexOf('[', start);
  const rows = [];
  let depth = 0, from = -1;
  for (let i = open + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '[') depth++;
    else if (ch === ']') { if (depth === 0) break; depth--; }
    else if (ch === '{') { if (depth === 0) from = i; depth++; }
    else if (ch === '}') { depth--; if (depth === 0 && from >= 0) { rows.push(src.slice(from, i + 1)); from = -1; } }
  }
  return rows;
}
const rows = moduleRows(MODS).map((text) => {
  const one = (f) => (text.match(new RegExp(`(?:^|[\\s{,])${f}:\\s*'((?:[^'\\\\]|\\\\.)*)'`)) || [])[1];
  /* `screens` is sliced off before the row's own fields are read: a screen row
     carries `menu` and `name` too, and reading the module's name out of one of
     them would be a check that silently measures the wrong thing. */
  const screensAt = text.indexOf('screens:');
  const head = screensAt < 0 ? text : text.slice(0, screensAt);
  const headOne = (f) => (head.match(new RegExp(`(?:^|[\\s{,])${f}:\\s*'((?:[^'\\\\]|\\\\.)*)'`)) || [])[1];
  return {
    text,
    key: headOne('key'),
    menu: headOne('menu') === undefined ? '' : headOne('menu'),
    name: headOne('name'),
    hasRoute: /route:\s*\{/.test(head),
    routeless: /route:\s*null/.test(head),
    aka: [...((head.match(/aka:\s*\[([^\]]*)\]/) || ['', ''])[1]).matchAll(/'([^']+)'/g)].map((m) => m[1]),
    why: headOne('why'),
    screens: screensAt < 0 ? [] : [...text.slice(screensAt).matchAll(/\{[^{}]*\}/g)].map((m) => ({
      text: m[0],
      menu: (m[0].match(/menu:\s*'((?:[^'\\]|\\.)*)'/) || [])[1],
      name: (m[0].match(/name:\s*'((?:[^'\\]|\\.)*)'/) || [])[1],
      aka: [...((m[0].match(/aka:\s*\[([^\]]*)\]/) || ['', ''])[1]).matchAll(/'([^']+)'/g)].map((x) => x[1]),
      why: (m[0].match(/why:\s*'((?:[^'\\]|\\.)*)'/) || [])[1],
    })),
  };
});
ok('…and it is READ as a table: every row carries a key, a name, and a route or an explicit marker that it has none',
  rows.length >= 30 && rows.every((r) => r.key && r.name && (r.hasRoute || r.routeless)),
  rows.length
    ? `${rows.length} modules; ${rows.filter((r) => !r.key || !r.name || !(r.hasRoute || r.routeless)).map((r) => r.key || '?').join(', ') || 'all complete'}`
    : 'no rows parsed — this check is measuring nothing');

/* A name that means two modules, or an older spelling that collides with a
   current name, is the drift this table exists to end, reappearing inside it. */
const allNames = rows.map((r) => r.name);
const dupNames = allNames.filter((n, i) => allNames.indexOf(n) !== i);
ok('…no two modules answer to the same name', dupNames.length === 0, dupNames.join(', ') || `${allNames.length} names`);
const nameSet = new Set(allNames);
const akaClash = rows.flatMap((r) => r.aka.filter((a) => nameSet.has(a)));
ok('…and no older spelling collides with a current name', akaClash.length === 0, akaClash.join(', ') || 'none');

/* Where the menu label and the heading differ, the table has to say WHY. That is
   the whole difference between a deliberate decision and the nine that were
   simply drift, and it is the half that was missing every time. */
const silentDiff = [
  ...rows.filter((r) => r.menu && r.menu !== r.name && !r.why).map((r) => r.key),
  ...rows.flatMap((r) => r.screens.filter((s) => s.menu && s.name && s.menu !== s.name && !s.why).map((s) => `${r.key}/${s.name}`)),
];
ok('…and a menu label that differs from the heading it opens says in the row why it is deliberate',
  silentDiff.length === 0,
  silentDiff.length ? silentDiff.join(', ') + ' — give it the same name, or add a `why`' : 'every difference is explained');

/* THE COMPILE-TIME HALF. `ModuleName` is derived from the table rather than
   written out, and moduleHeader's module parameter is typed with it, so a screen
   that invents a module name fails to build instead of shipping a dead
   breadcrumb. Asserted by shape: if the union were ever widened back to `string`
   the breadcrumb would quietly become a free-text field again. */
ok('`ModuleName` is DERIVED from the table, not written out beside it',
  /export type ModuleName = Module\['name'\] \| NonNullable<Module\['aka'\]>\[number\];/.test(MODS));
/* The overload is what carries the type. The IMPLEMENTATION signature still
   takes `string`, as an implementation signature must, and it is not callable
   from outside the file — so the check is that the first declared overload names
   ModuleName and that the single-argument escape hatch is the SCREEN form, not a
   second way to pass a module. Widen either back to a bare `string` overload and
   the breadcrumb is a free-text field again. */
ok('…and moduleHeader takes the module as a ModuleName, so a fourth list is a compile error',
  /export function moduleHeader\(module: ModuleName, tab: string \| undefined\):/.test(CHROME)
  && /export function moduleHeader\(screen: string\):/.test(CHROME)
  && !/export function moduleHeader\(label: string, tab\?: string\):[^{]*;/.test(CHROME),
  'moduleHeader(module: ModuleName, tab) + moduleHeader(screen)');
ok('…and the breadcrumb asks the table whether a segment has anywhere to go before drawing it as a link',
  /moduleHasRoute\(seg\)/.test(CHROME) && /: <span>\{seg\}<\/span>/.test(CHROME),
  'a module with no route is plain text, not a button');

/* THE RUN-TIME HALF, read from the screens themselves: every module name any
   screen actually passes as a breadcrumb module must be a row in the table, and
   must have a route. Both halves matter — an unknown name is a dead link, and a
   known name with no route drawn as a link is the same dead link with a tidier
   provenance. */
const headerCalls = [];
for (const f of WEB_FILES) {
  if (/ScreenChrome\.tsx$/.test(f)) continue;
  for (const m of code(read(f)).matchAll(/moduleHeader\(\s*'((?:[^'\\]|\\.)*)'\s*,/g)) headerCalls.push({ name: m[1], file: rel(f) });
}
const known = new Set([...allNames, ...rows.flatMap((r) => r.aka)]);
const strangers = headerCalls.filter((c) => !known.has(c.name));
ok('every module name a screen puts in a breadcrumb is a row in the table',
  headerCalls.length >= 30 && strangers.length === 0,
  strangers.length ? strangers.map((c) => `${c.name} (${c.file})`).join('; ') : `${headerCalls.length} breadcrumb call sites checked`);
const rowFor = (n) => rows.find((r) => r.name === n || r.aka.includes(n));
const goNowhere = [...new Set(headerCalls.filter((c) => { const r = rowFor(c.name); return r && !r.hasRoute; }).map((c) => `${c.name} (${c.file})`))];
ok('…and every one of them has somewhere to go, so no breadcrumb is a live link onto Home',
  goNowhere.length === 0, goNowhere.join('; ') || `${new Set(headerCalls.map((c) => c.name)).size} distinct modules, all routed`);

/* THE MENU IS GENERATED FROM THE SAME ROWS. Every section used to open
   `can('x.view') && { label: 'Some Name', el: section('Some Name', [` — the
   label written out twice, on the line that also decided the permission. A
   literal there is a menu name that no longer has to agree with anything. */
ok('the menu’s section labels are read from the table rather than written out again',
  !/\{ label: '[^']+', el: (section|moduleSection)\(/.test(APP)
  && (APP.match(/\{ label: menu\('[a-z]+'\), el: (section|moduleSection)\(menu\('[a-z]+'\)/g) || []).length >= 30,
  `${(APP.match(/\{ label: menu\('[a-z]+'\), el: /g) || []).length} sections built from the table`);
ok('…and the router’s list of destinations lives in the table too, so it cannot drift from the names',
  /export type Nav = /.test(MODS) && !/^type Nav = /m.test(APP) && /type Nav, /.test(APP));
ok('…and openModule routes THROUGH the table instead of switching on the breadcrumb’s text',
  /const openModule = \(label: string\) => \{\s*const route = moduleByName\(label\)\?\.route;/.test(APP.replace(/\s*\n\s*/g, ' ').replace(/ +/g, ' '))
  || /moduleByName\(label\)\?\.route/.test(APP),
  'openModule → moduleByName(label).route → openRoute');

// ---------------------------------------------------------------------------
section('9. A RECORD\'S OWN REFERENCE IS HEADED THE SAME WORD EVERYWHERE');
// ---------------------------------------------------------------------------
/* The same concept — the identifying number a record carries itself — was headed
 * TEN different ways across the registers: Number, Ref, Reference, Ref No, No.,
 * No, "Assessment #", "Req No", "PO No" and "Record number". An officer reading
 * across two screens had to work out each time whether the first column was the
 * record's reference, somebody else's reference, or a quantity.
 *
 * The rule is the bare word "Reference" where the register already says what
 * kind of record it holds, and a QUALIFIED form only where two references appear
 * in one table — Accounts Payable's bills carry both our own and the supplier's,
 * and the EDRMS capture list carries the record number the other system gave the
 * document, so those are named rather than left to be guessed.
 *
 * `key: '…', label: '…'` is required in the match: "Number" is also the name of
 * a FIELD TYPE in the form designer and the screen builder, and a scan that
 * counted those would be unfixable without renaming a data type. */
{
  const ABBREVIATED = /key:\s*'[^']*',\s*label:\s*'(Number|Ref|Ref No|Ref no|Reference No|No\.|No|Assessment #|Req No|PO No|Record number|Supplier ref)'/g;
  const offenders = [];
  for (const f of walk(WEB)) {
    for (const m of code(read(f)).matchAll(ABBREVIATED)) offenders.push(`${rel(f)}: "${m[1]}"`);
  }
  const spelled = [];
  for (const f of walk(WEB)) {
    for (const m of code(read(f)).matchAll(/key:\s*'[^']*',\s*label:\s*'([A-Za-z ]*[Rr]eference)'/g)) spelled.push(m[1]);
  }
  ok('No register heads a record’s own reference with an abbreviation or a bare "Number"',
    offenders.length === 0,
    offenders.length ? offenders.join(', ') + ' — head it "Reference", or a qualified "<what> reference" where two references share a table' : '');
  ok('…and the registers that do head one all spell it the same way',
    spelled.length >= 20 && spelled.every((l) => /(^|\s)[Rr]eference$/.test(l)),
    `${spelled.length} columns: ${[...new Set(spelled)].sort().join(', ')}`);
}

// ---------------------------------------------------------------------------
section('10. THE FIRST FIVE MINUTES');
// ---------------------------------------------------------------------------
/* Three things a new officer met on their first morning, all of them fixable and
 * none of them a server behaviour, so none of them was visible to a green gate.
 *
 *   • THE HOME SCREEN DEFAULTED ALPHABETICALLY, so the first screen anybody ever
 *     saw in this product was ACCOUNTS PAYABLE — the council's unpaid supplier
 *     bills — because that is what sorts first.
 *   • THE MENU OPENED FULLY COLLAPSED: 32 shut headings and nothing saying which
 *     of them held their job.
 *   • THE ONLY SEARCH IN THE SHELL SEARCHED MENU LABELS. Finding a customer took
 *     three clicks and a page load from every screen in the product, while the
 *     endpoints for a real search sat in the API with nothing calling them. */
{
  const HOME = code(read(path.join(WEB, 'HomeDashboards.tsx')));
  ok('The Home landing opens on the module a council’s day runs on, not on whatever sorts first',
    /moduleRank\(a\.key\) - moduleRank\(b\.key\)/.test(HOME) && !/^\s*const allowed = mods\.filter\(\(m\) => can\(m\.perm\)\)\.sort\(\(a, b\) => a\.label\.localeCompare\(b\.label\)\);/m.test(HOME),
    'ordered by Modules.ts rank, alphabetical only as the tie-break');
  ok('…and on the first module the officer can WRITE to, falling back to the first they can view',
    /editPermFor\(m\.perm\)/.test(HOME) && /const editable = shown\.find/.test(HOME));
  ok('…while a saved order — the officer’s own choice — still wins over that default',
    /if \(savedOrder\.length\) return shown\[0\]\?\.key/.test(HOME));

  /* ---- WHAT THIS COUNCIL ACTUALLY RUNS -----------------------------------
     Permission answers "may this officer"; the module switch answers "does this
     council run it at all", and they are different questions. All three places
     that offer a module — the left menu, the Home tab strip and the global
     search — have to ask both, or the one that forgot becomes the single door
     left open after the others closed. The server refuses either way (the auth
     guard checks the switch beside the permission), so a miss here is a menu
     entry that answers 403 rather than an exposure, and it is still a menu
     entry that lies about what pressing it does. */
  ok('All three places that offer a module ask whether this council runs it, not only whether the officer may open it',
    /&& modOn\(key\)/.test(APP)
    && /centralModules\(can, moduleIsOn\)/.test(APP)
    && /permModuleIsOn\(m\.perm\)/.test(HOME),
    'left menu, global search and first-run landing in App.tsx, the Home strip in HomeDashboards.tsx');
  ok('…and the switch screen itself is reachable from the menu, so a council that switched something off can switch it back on',
    /key: 'modules', label: 'Modules'/.test(APP) && /nav === 'modules'/.test(APP));

  ok('The menu opens the section holding the screen you are on',
    /groupOf\.current\.get\(activeKey\)/.test(APP) && /setOpen\(\(o\) => \(o\[g\] \? o : \{ \.\.\.o, \[g\]: true \}\)\)/.test(APP));
  ok('…and exactly ONE section on a browser that has never seen this officer, not none and not all 32, '
    + 'chosen from the modules this council actually runs',
    /const first = centralModules\(can, moduleIsOn\)\[0\];/.test(APP) && /return first \? \{ \[first\.menu\]: true \} : \{\};/.test(APP));

  /* The three routes that existed with nothing calling them. Named, because a
     discovery check for "a search that searches records" has no way to know
     what it missed. */
  ok('The shell has one always-visible search box, and it looks for RECORDS as well as menu labels',
    /function GlobalSearch\(/.test(APP)
    && /api\.searchCustomers\(term\)/.test(APP) && /api\.searchPropertiesTool\(term\)/.test(APP)
    && /api\.srList\(\{ q: term, scope: 'all' \}\)/.test(APP)
    && /centralModules\(can, moduleIsOn\)/.test(APP));
  ok('…and the three routes it calls are the permission-scoped ones the API already gated',
    ['customers/customers.controller.ts', 'property-tools/property-tools.controller.ts', 'servicerequests/sr.controller.ts']
      .every((c) => CONTROLLER_MODULE.has('apps/api/src/' + c)),
    ['customers', 'property-tools', 'servicerequests'].map((c) => CONTROLLER_MODULE.get(`apps/api/src/${c === 'servicerequests' ? 'servicerequests/sr' : c + '/' + c.replace('property-tools', 'property-tools')}.controller.ts`)).join(', '));
  ok('…and the client asks for each half only on the permission that module’s menu section is offered on, read from the table',
    /moduleByKey\('customers'\)\?\.perm\[0\]/.test(APP) && /moduleByKey\('property'\)\?\.perm\[0\]/.test(APP)
    && /moduleByKey\('servicerequests'\)\?\.perm\[0\]/.test(APP));
  ok('…and it debounces, so an officer typing a name does not fire a request per keystroke',
    /timer\.current = setTimeout\(/.test(APP) && /\}, 250\);/.test(APP)
    && /clearTimeout\(timer\.current\)/.test(APP) && /if \(mine !== seq\.current\) return;/.test(APP),
    'one request 250ms after the last keystroke, and a stale answer is dropped by sequence number');
  ok('…and it is driven by the shared suggestion-keys helper rather than a fourth hand-written key handler',
    /useSuggestionKeys\(hits, open, pick/.test(APP) && /from '\.\/a11y'/.test(APP));
  ok('…and a search that FAILED says so, instead of reporting "no matches" over a read that never happened',
    /Could not search \{failed\.join\(' or '\)\}/.test(APP) && /\{hits\.length === 0 && failed\.length === 0 && \(/.test(APP));
}

/* =============================================================================
 * A LIST YOU CANNOT ADD TO, AND CANNOT OPEN.
 *
 * The complaint that produced this check was "how do you add a service review?"
 * and the answer was: from the process, on a tab, which the screen called
 * Service Reviews did not say and gave no way to reach. Two tables, no create
 * button, no row that opened. Somebody stood on the screen named after the
 * thing and concluded the feature did not exist.
 *
 * That is a SHAPE, not one screen, and it is the shape this asserts against.
 * A DataGrid with neither `onCreate` nor `onRowClick` is a list you can look at
 * and do nothing with. Sometimes that is exactly right - a reconciliation, a
 * dashboard, a derived list of findings - and sometimes it is a hole. The
 * difference cannot be computed, so it is DECLARED: every such grid is named
 * below with the reason it is read-only, and a new one fails this check until
 * somebody writes the reason down.
 *
 * Writing the reason down is the point. Every entry here was either a deliberate
 * decision nobody had recorded, or a gap nobody had noticed, and the two were
 * indistinguishable from the screen.
 * ===========================================================================*/
section('Read-only registers are read-only ON PURPOSE');
{
  /* gridId -> { why, kind }. Keep the reasons short and keep them TRUE; a wrong
     one here is worse than no entry, because the next reader will believe it.

     TWO KINDS, and the difference decides whether the screen owes anybody an
     explanation:

       'elsewhere'  a register of real records that are CREATED somewhere else.
                    Somebody will stand on it looking for the button, so the
                    screen has to say where the records come from. That is the
                    second assertion below.
       'derived'    computed output: a census, a diagnostic, a reconciliation,
                    a list of findings. Nobody asks how to add a row to the
                    encryption census, and a paragraph explaining that you
                    cannot would be noise on a screen that is already plain. */
  const READ_ONLY_ON_PURPOSE = {
    'admin:restore-runs': { kind: 'derived', why: 'The record of each restore done from Administration, Restore, with who and why. A restore is started from the list of backups above it, never typed in here (build 58).' },
    'admin:refresh-runs': { kind: 'derived', why: 'The record of each refresh of Test from Live, with the backup used and what happened to contact details. A refresh is started from the list of Live\'s backups above it, never typed in here (build 66).' },
    'admin:backups': { kind: 'derived', why: 'The record of each backup taken. A backup is started with the Back up now button, never typed in here (build 39).' },
    'rates_settlement_files': { kind: 'derived', why: 'A record of each BPAY or Australia Post file loaded and what it posted. A file is loaded on the Load a file tab, never typed in here.' },
    'fee-charges': { kind: 'elsewhere', why: 'A charge is raised by the module that prices the work, or by Payment Transactions. One typed in here would have no debtor, no due date, no document and no GL posting — an AR invoice is the right instrument, and the screen says so.' },
    'gov:interests': { kind: 'elsewhere', why: 'A declaration is made in the chamber and recorded on the meeting running sheet, at the item it concerns. One entered afterwards would have no meeting behind it.' },
    'contrib:register': { kind: 'elsewhere', why: 'A s7.11 contribution is levied on a development application at consent, in Building & Planning. The register is the view across them; receipt and waive are on the row.' },
    'process-records': { kind: 'derived', why: 'Which records each step of a published map creates. The records are edited on the step itself.' },
    'privacy-plan': { kind: 'derived', why: 'What an erasure would do if carried out. Nothing here is a record anybody creates.' },
    'edrms-stale': { kind: 'derived', why: 'Files sitting in the drop folder that nothing has claimed. Produced by watching a folder, not entered.' },
    'edrms-queue': { kind: 'derived', why: 'What is waiting to be swept. Created by dropping a file in the folder, which is the whole point of the folder.' },
    'edrms-batches': { kind: 'derived', why: 'The history of sweeps that have run. A past sweep is not something anybody adds.' },
    'enc-columns': { kind: 'derived', why: 'A census of the database: which columns hold personal data and which are encrypted. Read from the schema every time it is opened.' },
    'storage-columns': { kind: 'derived', why: 'The same census for attachment storage. Read from the schema, never entered.' },
    'store-findings': { kind: 'derived', why: 'What the storage check concluded. A finding is an output; one typed in by hand would be a lie about the system.' },
    'reminders-sent': { kind: 'derived', why: 'One row per reminder the council has actually sent before a due date. It is also what stops a reminder being sent twice (migration 0299), so a row here is the reason somebody is not told the same thing again tomorrow — one typed in by hand would silence a real reminder. What a council CHANGES is the watch above it: whether to send, how many days ahead, and where a staff one goes.' },
  };

  const grids = [];
  for (const f of walk(WEB)) {
    const src = read(f);
    /* Each <DataGrid …> opening tag, whole, so the props are read from the tag
       rather than from anywhere in the file that happens to say onRowClick.
       `gridId` is required in the match, not merely read out of it: two of
       these files mention <DataGrid> in a comment, and without that anchor the
       scan ran from the prose to the next `/>` in the code and reported a grid
       that does not exist. A check with false positives gets switched off. */
    for (const m of src.matchAll(/<DataGrid\s[\s\S]*?\/>/g)) {
      const tag = m[0];
      const id = (tag.match(/gridId=["'{`]([A-Za-z0-9:_-]+)/) || [])[1];
      if (!id) continue;
      const hasCreate = /onCreate=/.test(tag);
      const hasOpen = /onRowClick=/.test(tag) || /actions=/.test(tag);
      if (!hasCreate && !hasOpen) grids.push({ id, file: rel(f), src });
    }
  }
  /* A grid with no create of its own is NOT a dead end when the screen around
     it offers one - Investments puts its form above the grid rather than
     behind a DataGrid prop, and that is a perfectly good screen. Checking the
     file rather than only the tag is what keeps this assertion pointed at the
     defect instead of at a layout choice. */
  const CREATE_AFFORDANCE = /(createLabel=)|([+＋]\s*(Add|New|Create|Start|Record|Raise|Map|Book|Lodge|Declare|Enter)\b)|>\s*(Add|New|Create|Start|Record|Raise|Book|Lodge|Declare)\s+[a-z]/;
  const deadEnds = grids.filter((g) => !CREATE_AFFORDANCE.test(g.src));
  const undeclared = deadEnds.filter((g) => !(g.id in READ_ONLY_ON_PURPOSE));
  ok('Every list a user cannot add to and cannot open is declared read-only on purpose, with the reason',
    undeclared.length === 0,
    undeclared.length
      ? undeclared.map((g) => `${g.id} (${g.file})`).join(', ')
        + ' — give it a create or a way to open a row, or add it to READ_ONLY_ON_PURPOSE in this file with the reason'
      : `${deadEnds.length} read-only grid(s) on screens with no create, all declared`);

  /* The other half, and the one that actually answers the complaint: a screen
     that cannot be added to has to SAY where the records come from. A reason
     living only in this test file helps nobody standing on the screen. */
  const silent = [];
  for (const [id, entry] of Object.entries(READ_ONLY_ON_PURPOSE)) {
    if (entry.kind !== 'elsewhere') continue;   // derived output owes nobody an explanation
    const owner = deadEnds.find((g) => g.id === id);
    if (!owner) continue;          // grid gone or now has a way in: fine
    const src = owner.src;
    /* Looking for prose that points somewhere else — the words a screen uses
       when it explains that the record is made elsewhere. */
    if (!/raised (by|on|in)\b|recorded (by|on|during)\b|levied\b|not typed in here|no button here|cannot be added here/i.test(src)) {
      silent.push(id);
    }
  }
  ok('…and each of those screens says on itself where its records actually come from, rather than leaving '
    + 'somebody to conclude the feature is missing',
    silent.length === 0, silent.length ? `silent: ${silent.join(', ')}` : '');
}

/* =============================================================================
 * THE EMPTY STATE IS THE SCREEN.
 *
 * On a council's first day almost every register here is empty, so for the
 * first weeks the empty state is the whole of what the product says about
 * itself - at the exact moment it is being judged. Sixty-eight of them said
 * "No data.", "No debtors." or nothing at all, which tells a reader something
 * they can already see and nothing they need.
 *
 * Two things are asserted, and the second is the one that matters:
 *
 *   every grid HAS an empty state, and
 *   it is long enough to have said how the first row gets there.
 *
 * A length test is a crude proxy for "useful" and it is used deliberately: it
 * cannot be satisfied by "No data." and it cannot be gamed without writing a
 * sentence, which is all this is trying to force. The `emptyState(what, how)`
 * helper in DataGrid.tsx is the shape the sentence should take.
 * ===========================================================================*/
section('Every register says what it holds when it is empty');
{
  /* Derived output that is genuinely better short. "Nothing disagreed" is the
     right answer from a check, and a paragraph under it would be noise. */
  const SHORT_IS_RIGHT = new Set(['store-findings']);

  const missing = [], thin = [];
  for (const f of walk(WEB)) {
    const src = read(f);
    for (const m of src.matchAll(/<DataGrid\s[\s\S]*?\/>/g)) {
      const tag = m[0];
      const id = (tag.match(/gridId=["'{`]([A-Za-z0-9:_-]+)/) || [])[1];
      if (!id || SHORT_IS_RIGHT.has(id)) continue;
      /* The tag match stops at the first `/>`, which a grid with JSX inside
         toolbarExtra reaches early - so an `empty` after that point is real
         and simply outside this slice. Falling back to the whole file for the
         absence check is what stops this reporting screens that are fine. */
      const hasEmpty = /\bempty=/.test(tag) || new RegExp(`gridId=["'\`]${id}["'\`][\\s\\S]{0,4000}?\\bempty=`).test(src);
      if (!hasEmpty) { missing.push(`${id} (${rel(f)})`); continue; }
      const lit = tag.match(/\bempty=["']([^"']*)["']/);
      if (lit && lit[1].length < 34) thin.push(`${id}: "${lit[1]}"`);
    }
  }
  ok('Every register tells somebody what it holds when it has nothing in it',
    missing.length === 0, missing.join(', '));
  ok('…and says it in a sentence rather than in two words, because "No data." is something the reader '
    + 'can already see and the half they need is how the first row gets there',
    thin.length === 0, thin.join(' | '));
}

/* =============================================================================
 * NO BROWSER DIALOGS.
 *
 * `window.prompt`, `window.alert` and `window.confirm` draw an operating-system
 * box outside the page. It cannot be styled, cannot be validated, is not in the
 * document so a screen reader never meets it, blocks the whole tab while it is
 * open, and to a council officer it looks like the browser has failed rather
 * than like part of the product they bought.
 *
 * The prompts were the worse half, and not because they were ugly. Several read
 *
 *     const a = prompt('Amount received:'); if (!Number(a)) return;
 *
 * on figures that post to the general ledger - so "12,500", "$12500" or a
 * fat-fingered letter closed the box and did nothing at all, silently. The
 * shared dialog in Dialog.tsx validates the value and says what is wrong with
 * it.
 *
 * The exemption list is empty and should stay that way. If one is ever needed,
 * name it here with the reason.
 * ===========================================================================*/
section('The product draws its own dialogs');
{
  /* WHY prompt AND alert ARE AT ZERO AND confirm IS A RATCHET.
     The prompts and the alerts were counted, converted and are now banned
     outright. `window.confirm` turned out to be in thirty files - far more
     than the sweep that started this had found - and converting all of them in
     one pass would be a very large change landing beside two others. So it is
     a RATCHET instead: the number may fall and may never rise. That keeps the
     count honest and visible rather than parked in somebody's head, and every
     one converted tightens the bound.
     LOWER THIS NUMBER when you convert one. Do not raise it.
     Re-measured against the corrected comment stripper and unchanged at 30: see
     the re-baseline note in the next section for the working.

     ---- 30 → 34, AND WHY A RATCHET WENT UP ---------------------------------

     THIS IS THE MEASUREMENT GETTING HONEST, NOT THE STAFF APP GETTING WORSE.
     Four more files were always there; this check could not see them.

     The pattern below carried a negative lookbehind — no `.` and no word
     character immediately before the name — and the note beside it said the
     lookbehind was there to let `confirm.ask(`, the shared dialog, through.
     It does do that. It also, silently, let through `window.confirm(`, which
     is the single most common way anybody writes a browser confirmation and
     is the exact spelling in this check's own title. Four of the low-code
     builder screens use it: FieldCanvas.tsx, NavigationDesigner.tsx,
     QueryBuilder.tsx and ScreenBuilder.tsx. Not one of them was in the count,
     and none of them is in the 30, so the true figure was 34 all along.

     The same blind spot applied to the prompt and alert BAN directly above,
     which is the more serious half: that assertion is `=== 0` and it is what
     stops a browser dialog coming back at all — and `window.alert(` walked
     straight past it. The staff app happens to have none today, so nothing was
     hidden there; the hole was open, not used.

     A ratchet's integrity comes from the note explaining every movement, not
     from the number only ever falling. The rule is unchanged and so is the
     direction of travel: LOWER IT as you convert a screen, and never raise it
     to make a failure go away. It was raised here exactly once, to the number
     the fixed pattern actually finds, and that number is written down beside
     the four files that caused it.

     34 → 33. NavigationDesigner.tsx was converted to useConfirm() when it
     started composing the resident app's menu as well as the staff sidebar.
     It is a good example of why the browser dialog is not good enough: removing
     a menu entry costs different things depending on what the entry is, and for
     one that was RENAMING part of the resident app it costs the council's
     wording — the app goes back to what it ships with. A `confirm()` string
     cannot say that in two paragraphs and cannot be read out; the dialog can.

     33 → 0, on 2026-10-24. The remaining thirty-three files were converted in
     one pass: sixty-three call sites across the staff app, each one now asking
     its question in the product's own dialog with a sentence saying what
     actually happens and a button that names the act rather than saying OK.

     Three things came out of doing it that are worth keeping:

       · A browser confirm has room for one line, so a screen that needed two
         simply did not say the second. Several of these had a `\n\n` second
         paragraph crammed into the string, and several more had nothing where
         the consequence should have been. Every one now says what it costs:
         retiring a venue type keeps the value on the bookings that already
         carry it; deleting a document template leaves the documents already
         generated from it untouched; deactivating an officer ends their live
         sessions at once.

       · The dialog renders IN THE TREE rather than through a portal, so on a
         screen whose root is a click-catching overlay the node has to go inside
         the inner panel. Put on the overlay, a click on Confirm bubbles into
         the overlay's onClick and shuts the screen underneath the answer. Three
         screens needed that care.

       · The last match in the staff app was not a dialog at all. MfaPanel took
         a prop called `confirm`, which is the API call that finishes enrolling
         an authenticator, and this pattern counts a bare `confirm(`. It is
         renamed `completeEnrolment`: a correct line being counted as a breach
         is a ratchet that can never reach nil, and a nil that is only nil
         because the pattern was weakened is worth nothing.

     THE BUDGET IS NOW NIL AND STAYS THERE. Together with the `=== 0` ban on
     prompt and alert above it, no screen in the staff app asks a question, or
     reports anything, in a browser dialog. */
  const CONFIRM_BUDGET = 0;

  const banned = [];
  const confirms = new Set();
  for (const f of walk(WEB)) {
    /* Comments are stripped first. Several of these call sites now carry a note
       explaining what they REPLACED, and a check that counted the word in its
       own explanation would be unfixable without deleting the reasoning.

       THROUGH THE SHARED code(), which it did not used to be. This check kept its
       own two-line stripper, and so kept its own copy of the blind spot section 0
       exists for, PLUS one of its own: it only struck out a `//` comment that
       began a line, so a `confirm(` written after a trailing `//` on a line of
       code counted as a live call. Two strippers in one file is two sets of
       blind spots to find, and the second one had nothing asserting it at all. */
    const stripped = code(read(f));
    /* `window.` AND `globalThis.` ARE PART OF THE SHAPE, NOT SOMETHING TO SKIP.
       The lookbehind below is still here and still does its job — it is what
       lets `confirm.ask(`, the shared dialog, and a local `const confirm =
       useConfirm()` through — but it used to be the WHOLE pattern, and a
       lookbehind that refuses a preceding `.` refuses `window.confirm(` along
       with everything else. That is the canonical spelling of the very thing
       this section bans, and four screens were using it unseen. So the object
       prefix is now matched EXPLICITLY, before the lookbehind applies, rather
       than being excluded as though it were a property access on something
       else. See the 30 → 34 note on CONFIRM_BUDGET above. */
    for (const m of stripped.matchAll(/(?<![.\w])(?:(?:window|globalThis)\s*\.\s*)?(prompt|alert|confirm)\s*\(/g)) {
      const before = stripped.slice(Math.max(0, m.index - 12), m.index);
      if (/confirm$/.test(before) || /\.\s*$/.test(before)) continue;
      if (m[1] === 'confirm') confirms.add(rel(f));
      else banned.push(`${rel(f)}: ${m[1]}(`);
    }
  }
  /* THE WALK, ASSERTED. Both checks below are "this is empty" or "this is at
     most N", and a walk that read nothing satisfies both. */
  ok('…and the staff-app walk this was counted over actually read apps/web/src',
    walk(WEB).length >= 100, `${walk(WEB).length} file(s) walked`);
  ok('No screen collects a value in a browser prompt or reports anything in a browser alert — a prompt '
    + 'cannot be validated, and both are outside the page where a screen reader never meets them',
    banned.length === 0,
    banned.length ? [...new Set(banned)].join(', ') : 'checked every .tsx in the staff app');
  /* AND THE PATTERN STILL RECOGNISES WHAT IT COUNTS, in both spellings. The ban
     above is `=== 0`, which is the shape that goes green when a pattern stops
     matching rather than when the screens were fixed — and that is not
     hypothetical here: this pattern DID stop matching one of the two spellings,
     for as long as anybody can tell, and nothing said so. Written-out examples,
     so the pattern is tested against a known answer rather than only against a
     staff app that is supposed to be clean. */
  {
    const probe = (src) => [...code(src).matchAll(
      /(?<![.\w])(?:(?:window|globalThis)\s*\.\s*)?(prompt|alert|confirm)\s*\(/g)].map((m) => m[1]);
    const sees = (src, want) => probe(src).includes(want);
    const blind = [];
    if (!sees("if (confirm('really?')) go();", 'confirm')) blind.push('a bare confirm(');
    if (!sees("if (window.confirm('really?')) go();", 'confirm')) blind.push('window.confirm(');
    if (!sees("globalThis.alert('done');", 'alert')) blind.push('globalThis.alert(');
    if (!sees("const v = prompt('name?');", 'prompt')) blind.push('a bare prompt(');
    if (!sees("window.alert('done');", 'alert')) blind.push('window.alert(');
    /* …and the two it must NOT see, or the ratchet counts the shared dialog as
       the thing it exists to replace and can never reach zero. */
    if (probe("await confirm.ask('really?');").length) blind.push('it wrongly counts confirm.ask(');
    if (probe("await this.confirm('really?');").length) blind.push('it wrongly counts a method call');
    ok('The browser-dialog pattern still recognises every spelling it bans, and still ignores the shared dialog',
      blind.length === 0,
      blind.length ? `BLIND TO: ${blind.join('; ')} — the checks above are passing because the pattern stopped matching`
                   : 'bare, window. and globalThis. forms all seen; confirm.ask and method calls ignored');
  }
  ok(`window.confirm is down to ${confirms.size} file(s) and may not go back up`,
    confirms.size <= CONFIRM_BUDGET,
    confirms.size > CONFIRM_BUDGET
      ? `${confirms.size} files, budget ${CONFIRM_BUDGET}. Use useConfirm() from Dialog.tsx, and lower CONFIRM_BUDGET in this file.`
      : `${confirms.size} of a budget of ${CONFIRM_BUDGET}`);
}


/* =============================================================================
 * ONE ANSWER FOR "THAT SAVED", ONE FOR A STATUS CHIP, AND ONE FOR "WHY IS THIS
 * BUTTON DEAD?".
 *
 * The kit standardised how this product LOOKS and never standardised how it
 * BEHAVES, so about thirty authors each answered the same two questions
 * privately and the answers disagreed. Both answers now live in ui.ts
 * (`useFlash` and `StatusChip`), and the screens are being converted to them.
 * These checks exist because a conversion pass that is not held in place is a
 * conversion pass that is undone by the next screen somebody writes.
 *
 * What was counted, before any of it was fixed:
 *
 *   • SIX names for the confirmation's state (banner, msg, flash, note, saved,
 *     toast), NINE different auto-dismiss durations between 3000 and 9000 ms,
 *     and twenty-four screens where the green strip is set and cleared by
 *     nothing at all. An officer keying ten supplier bills in Accounts Payable
 *     accumulated a confirmation about the third one and read it against the
 *     seventh.
 *
 *   • Chip, badge and pill builders in the high fifties of files, on ten corner
 *     radii, carrying NINE distinct reds, NINE distinct ambers and three
 *     greens. Nine reds is not nine meanings: "Declined", "Refused", "Failed"
 *     and "Overdue" are one thing to the officer reading the register, and they
 *     were three different reds on four screens.
 *
 * The four counts below are RATCHETS, in the same shape and for the same reason
 * as the `window.confirm` budget above: converting every screen in one pass
 * would be a very large change landing beside several others, so the number is
 * written down where it is visible instead of parked in somebody's head.
 * LOWER EACH BUDGET as you convert a screen. Never raise one. A budget that
 * reaches zero should be turned into `=== 0` and the comment deleted.
 *
 * ---- RE-BASELINED AFTER THE COMMENT STRIPPER WAS FIXED ----------------------
 *
 * Every number in this section, and the two outside it (`window.confirm` above
 * and the count-discard floor below), is measured over code()'s output, and until
 * this pass code() was quietly hiding 92 lines of five files from all of them
 * (section 0 says which, and why). The budgets were therefore re-measured from
 * scratch against the corrected reading, and a movement in either direction would
 * have had to be recorded here: UP means the hidden lines held real instances
 * that were never counted, which is the measurement being fixed rather than the
 * code getting worse, and is not a reason to raise anything quietly.
 *
 * NOT ONE OF THE SEVEN MOVED, and that is a claim worth the working, because the
 * expected answer was that several would:
 *
 *   TIMER_FILE_BUDGET       0  → 0
 *   TIMER_DURATION_BUDGET   0  → 0
 *   CHIP_BUDGET             11 → 11
 *   SAVE_GAP_BUDGET         69 → 68  (build 36: the kerbside street assignment folded into Bulk update)
 *   MUT_LITERAL_BUDGET      25 → 25
 *   CONFIRM_BUDGET          30 → 30
 *   COUNT_DISCARD_BUDGET    0  → 0
 *
 * Each ratchet's own pattern was run over the recovered regions ALONE, which is
 * the only way to answer this rather than diffing a total and hoping: no
 * setTimeout, no chip, badge or pill declaration, no `<button disabled={…}>`, no
 * `#5f6672`, no count endpoint call, and no prompt, alert or confirm appears
 * anywhere in the 92 lines. The reason is that the regions are small and are
 * nearly all JSX for a file input: two photo pickers, one attachment picker, the
 * top of one drawer component and one exported type. The one muted-grey literal
 * that WAS in there is the reason the blind spot was found at all, and it had
 * already been converted by hand before this pass, which is why that budget sits
 * at 25 rather than 26.
 *
 * What the 92 lines did hold was four defects that no check in this file or in
 * db/residentmoduletest.js could reach, and all four are now fixed in the
 * product rather than accommodated here: the staff-side intake questions marked
 * required with a hand-written asterisk and no aria-required
 * (ServiceRequestsWorkspace IntakeFields, now require() and RequiredMark); a
 * photo upload reachable only with a mouse, because a label was wrapping a
 * display:none file input (the same file's FilePicker, and its twin in
 * Attachments); and a FileReader failure that was silent on three screens
 * (Service Requests, Waste twice, Venue).
 * ===========================================================================*/
section('The shared kit answers "that saved", "what colour is this status" and "why is Save dead"');
{
  const UI_SRC = read(path.join(WEB, 'ui.ts'));
  const UI = code(UI_SRC);

  /* The shared answers have to still BE there. A check on the screens alone
     passes vacuously on the day somebody deletes the helper they were meant to
     be converted to. */
  ok('ui.ts exports the one confirmation hook and the one status chip, so there is something to convert screens TO',
    /export function useFlash\b/.test(UI) && /export function StatusChip\b/.test(UI) && /export function statusTone\b/.test(UI),
    'useFlash, StatusChip, statusTone');

  /* ONE duration, and it is a named constant rather than a number typed at each
     call site — which is how nine of them happened in the first place. */
  const flash = UI.slice(UI.indexOf('export const FLASH_MS'), UI.indexOf('export type StatusTone'));
  const flashLiterals = [...flash.matchAll(/setTimeout\([^,]*,\s*([A-Za-z_0-9]+)\s*\)/g)].map((m) => m[1]);
  ok('The shared confirmation has exactly ONE duration, named once, and no screen can pass its own',
    /export const FLASH_MS = \d+;/.test(UI)
      && flashLiterals.length === 1 && flashLiterals[0] === 'FLASH_MS'
      && !/duration|ms\?:/.test(UI.slice(UI.indexOf('export function useFlash'), UI.indexOf('const ok = state'))),
    `FLASH_MS, used ${flashLiterals.length} time(s)`);

  /* role="status" is a live region, and a live region only announces a CHANGE
     to something already in the accessibility tree. Half the hand-rolled
     banners are `{msg && <div role="status">…}`, which inserts the region and
     its text in one commit and on several combinations announces nothing. Both
     regions in the hook are therefore unconditional; the MESSAGE is what is
     conditional. This asserts exactly that shape. */
  const region = UI.slice(UI.indexOf('const flashRegion = createElement'), UI.indexOf('return { flash: state'));
  ok('The confirmation and failure live regions are mounted before there is a message, so a screen reader has '
    + 'something to announce a change ON — the message is what is conditional, not the region',
    /role: 'status'/.test(region) && /role: 'alert'/.test(region)
      && /ok \? createElement/.test(region) && /fail \? createElement/.test(region),
    'both regions unconditional, contents conditional');

  /* A status chip's colour comes from a MEANING, and there is a small, named
     set of them. The point of the set is that the 46 private chips can all map
     onto it; the point of asserting its size is that "add another tone" is how
     nine reds come back. */
  const tones = (UI.match(/export type StatusTone =([^;]*);/) || [])[1] || '';
  const toneNames = [...tones.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  ok('A status chip is coloured from a small, named set of MEANINGS rather than from a colour somebody chose, '
    + 'so "Declined", "Refused", "Failed" and "Overdue" cannot be three different reds again',
    toneNames.length >= 4 && toneNames.length <= 8 && /export const TONE_HEX/.test(UI),
    `${toneNames.length} tones: ${toneNames.join(', ')}`);

  /* ---- RATCHET 1: screens that still roll their own confirmation ---------- */
  /* BOTH OF THESE ARE AT THE FLOOR, so the two assertions below are `=== 0`
     rather than `<=`, which is what the instruction here said to do when a budget
     reached it. A budget of zero read as `<=` is indistinguishable from a ratchet
     nobody checks any more; `=== 0` states the property that now holds.
     The history, because the numbers are the whole point. 55 files, NINE
     durations between 3 and 9 seconds, and 24 screens whose green confirmation
     never disappeared at all — so an officer doing ten saves accumulated a stale
     banner describing an action three actions ago. The last seven were
     ContributionsWorkspace, GovernanceReport, GovernanceWorkspace,
     PrivacyWorkspace, ProcurementWorkspace, RatesFunctions2 and
     ServiceRequestsWorkspace, and between them they held all six surviving
     durations — ProcurementWorkspace alone showed the same kind of sentence for
     3, 3.5 and 4 seconds. The only duration left anywhere is FLASH_MS, inside the
     hook, which is asserted on its own above.
     If either of these goes non-zero, a screen has grown its own confirmation
     again. Convert it to useFlash() from ui.ts rather than relaxing this. */
  const TIMER_FILE_BUDGET = 0;
  const TIMER_DURATION_BUDGET = 0;

  const timer = /setTimeout\(\s*\(\s*\)\s*=>\s*set[A-Za-z0-9_]*\(\s*(?:null|''|"")\s*\)\s*,\s*(\d+)\s*\)/g;
  const timerFiles = new Set(); const durations = new Set();
  for (const f of walk(WEB)) {
    if (/[/\\]ui\.ts$/.test(f)) continue;            // the shared hook is the answer, not an instance
    for (const m of code(read(f)).matchAll(timer)) { timerFiles.add(rel(f)); durations.add(m[1]); }
  }
  ok('NO screen clears its own confirmation with its own setTimeout any more — every one of them goes through useFlash(), '
    + 'so a confirmation cannot outlive the screen it was about',
    timerFiles.size === TIMER_FILE_BUDGET,
    timerFiles.size === 0
      ? 'none left anywhere, and this assertion is === 0'
      : `${[...timerFiles].join(', ')} — ${timerFiles.size} file(s) where there must be none. Use useFlash() from ui.ts, `
        + 'and do NOT raise TIMER_FILE_BUDGET: it is at the floor.');
  ok('A confirmation is shown for exactly ONE length of time across the whole product, FLASH_MS, and it lives in the hook',
    durations.size === TIMER_DURATION_BUDGET,
    durations.size === 0
      ? 'no duration outside the hook, and this assertion is === 0'
      : `${durations.size} duration(s) outside the hook (${[...durations].sort((a, b) => a - b).join(', ')}), where there must `
        + 'be none. Every one of these is one screen deciding for itself how long its own sentence is readable for. Convert it '
        + 'to useFlash(), and do NOT raise TIMER_DURATION_BUDGET: it is at the floor.');

  /* ---- RATCHET 2: chips built privately ---------------------------------- */
  /* LOWER THIS as you convert a screen to StatusChip. A file counts as
     converted when it IMPORTS StatusChip from the kit — not merely when the
     word appears in it, because three screens happen to have named their own
     private component StatusChip, which is the whole finding in miniature. */
  /* 88 → 13 → 11, AND THIS IS THE FLOOR. The last two genuine chips went in this
     pass: KbWorkspace's `Badge` and ProcessWorkspace's `Pill`, the latter across
     seventeen call sites. Both were already the shared CHIP_SHAPE bar a radius
     (999 against 20, the same fully-rounded end at this height) and both painted
     from a pale-fill / dark-ink pair that is what chipColors() derives from one
     hex, so converting moved nothing on the screen. Two words did change colour,
     and both are the finding rather than a regression: KB drew `draft` in an amber
     (#945f06, one of the nine ui.ts counted) where the shared map reads draft as
     neutral, the same grey Payroll and Venue already draw; and Process drew
     `under_review` in its own amber, which is the waiting tone.
     ProcessWorkspace states its four CRITICALITY tones itself rather than taking
     them from statusTone(), and says why in a comment above them: criticality is
     a four-step ladder, not a status, and the one word the shared map knows —
     'critical' — it reads as `warning`, which is right for a health signal and
     wrong for the top of a ladder. Widening the map to suit one register is the
     collapse the map exists to prevent. That is the precedent 'executing' and
     'assessed' already set.

     WHAT IS LEFT IS NOT A CHIP. Every one of the eleven is now commented where it
     sits, so nobody has to come back here to find out:
       • EnvironmentChip (5) draws the "which system is this?" signal, whose
         abnormal state is a documented literal #a4004b precisely BECAUSE it must
         not be derived from the one colour that differs at every council.
       • EventAttendees (2), ProposalsScreen, PropertyToolsScreen, OfflineIndicator
         are a clickable filter toggle, a multi-select toggle, two inline-flex
         containers and a floating toast. They are named `chip` and `pill` and are
         not chips.
       • ArWorkspace's `chip` is the dunning STAGE, and it is coloured TEXT —
         `<span style={{ color, fontWeight: 600 }}>`, no fill, no radius. Making it
         a chip would be a change to the look of the collections register that
         nobody asked for, so its five stage colours stay literals. That file DID
         hold a chip, the third copy of `reconBadge`, and that one is now the
         shared ReconBadge.
     So do NOT lower this to chase the last eleven, and do not raise it either: a
     twelfth means a screen has grown a private chip again.

     RE-READ FROM SCRATCH, all eleven, in the same later pass that re-read the 69
     below, and for the same reason: none was misclassified. Five of the eleven
     are one file, EnvironmentChip, and they are its type, its state builder, its
     hook, its style function and the two components — one exception, counted six
     times, which is worth knowing before anybody reads "eleven private chips"
     as eleven screens. ArWorkspace's is coloured text with no fill and no
     radius, OfflineIndicator's carries a drop shadow and holds buttons, and the
     remaining four are toggles and containers that hold a control. */
  const CHIP_BUDGET = 11;

  const chipDecl = /(?:const|let|function)\s+([A-Za-z0-9_$]*(?:[Cc]hip|[Bb]adge|[Pp]ill)[A-Za-z0-9_$]*)\s*[=(:]/g;
  const onTheKit = /import\s*\{[^}]*\bStatusChip\b[^}]*\}\s*from\s*'\.\/ui'/;
  /* THE SHARED KIT ITSELF IS NOT "A SCREEN". This counts a builder that is
     private to one screen, and a component EXPORTED from a kit module is the
     opposite of that — it is the fix this ratchet exists to push people
     towards. ScreenTabs.tsx's TabBadge is the case: a count on a tab, inside a
     tab button, carrying no label of its own, which is not what StatusChip is
     and should not be bent into it.
     Deliberately a NAMED list and deliberately only for EXPORTED declarations,
     because the cheap version of this exclusion — "skip anything that looks
     shared" — is how a real private chip walks straight through a ratchet. A
     new kit module has to be added here by somebody, which is the review this
     is worth. */
  const KIT_MODULES = new Set(['ScreenTabs.tsx']);
  const privateChips = [];
  for (const f of walk(WEB)) {
    if (!/\.tsx$/.test(f)) continue;
    const src = read(f);
    if (onTheKit.test(src)) continue;
    const kit = KIT_MODULES.has(path.basename(f));
    for (const m of code(src).matchAll(chipDecl)) {
      if (kit && new RegExp(`export\\s+(?:function|const)\\s+${m[1]}\\b`).test(code(src))) continue;
      privateChips.push(`${rel(f)}:${m[1]}`);
    }
  }
  /* ---- RATCHET 3: a dead save button that does not say why ---------------- */
  /* THE FINDING. The census counted FOUR HUNDRED AND TEN places where a field
     being required was expressed ONLY by `disabled={!name.trim() || !code}` on
     the save button. The officer sees a grey button, is told nothing, and has to
     work out for themselves which of the controls in front of them it is waiting
     for. On the property form, which draws 121 controls from the council's own
     metadata, that is not a hint, it is a puzzle — and it is the single most
     common thing anybody says is not user-friendly about an ERP.

     THE ANSWER IS `useDialogForm().require()` AND `.saveButton()` IN Dialog.tsx.
     Between them they mark the field (the visible marker and `aria-required`
     agreeing), carry a legend where there is more than one, name what is still
     missing in a line beside the button AND in the button's own accessible
     description, and — because the button stays ENABLED — answer the question at
     the moment it is asked, by naming the first missing field and putting the
     cursor in it. The long note above `require()` in Dialog.tsx says why enabled
     beat disabled-and-explain: a disabled button is not focusable and fires no
     mouse events, so the one control that knows the answer is the one control
     nobody can interrogate.

     WHAT THIS COUNTS is one term per `disabled={…}` expression on a button that
     tests something for emptiness and is not about being busy, saving or
     permitted. It is narrower than the census's 410 — it reads buttons rather
     than forms — so treat the NUMBER as the scoreboard and the census as the
     finding. LOWER IT as you convert a form. Never raise it.

     410 → 248 → 201 → 75. The 126 that went in this pass were taken in order of
     HOW OFTEN A COUNCIL USES THE FORM, not in file order, because a form an
     officer fills in forty times a day is forty times the puzzle:

       • the front counter and the property file — the property drawer's six add
         panels, the street and suburb registers, customer property links, the
         customer merge, the SMS to a customer, property claims, the consolidation;
       • development and regulation — the whole of Planning (sixteen terms: lodge a
         DA, referrals, conditions, fees, parties, properties, the lodgement
         checklist, breaches, service of a notice, certificates, contributions, the
         determination's refusal reason, and the two settings forms) and the whole
         of Permits, INCLUDING the council's own custom fields on a permit type;
       • waste — the booking form and, with it, the council's own mandatory intake
         questions, which drew an asterisk that nothing kept; the reschedule, the
         comment, the communications log, the guide, the slots, the types;
       • bookings and payments — Venue (the venue, its fee tiers and sections, the
         two copy-from pickers, the event and venue types), Appointments, the
         driving range's move-bay, value card, lesson, voucher, message and order
         payment, and the rates counter's receipt, apportionment, raise, exemption,
         postponement and credit transfer;
       • community — contacts, segments, grants, reminders, events, key dates, the
         library, surveys and the subscriber update;
       • records and the rest — knowledge base, process mapping (six presses),
         assets (five), notifications (five), disposal authorities and classes,
         public holidays, the trigger date and the review decision, classification
         mappings, the retention sentence, the authority load, title import,
         lookup options, MFA, the two-step sign-in, reserves, and the AI panels.

     THREE HELPERS LEARNED THE RULE rather than being worked around, and that is
     where most of the leverage was: `Typeahead` (Planning), `CustomerTypeahead`,
     `AssessmentPicker`, `CollectionDatePicker`, `FieldInput` (Permits) and
     `CustomerMerge`'s `Picker` all now take a `field` prop, so whatever
     `require()` returned lands on the SEARCH BOX — the control with somewhere to
     put a cursor — instead of nowhere. Six `Field`/`Fld` wrappers took `htmlFor`
     and `required` for the same reason.

     WHAT IS LEFT IS 69, AND NONE OF THEM IS A REQUIRED FIELD. Every one is
     commented where it sits, naming which of the recognised shapes it is, so
     nobody has to come back here to find out: a label that already states the
     reason ("Pay 0 creditors · $0.00", "Refund $0.00", "Send to 0", "Recognise
     $0.00", "Import 0 rows", "Notify 0 parties"); a record somebody else holds; a
     visible sentence directly above; a browser without speech recognition; a
     double-submit guard; a bulk change that must read back first; a tick box
     switched off; pagination; and "nothing has been changed".

     75 → 69: THE ELEVEN IN THE GOVERNANCE SCREENS WERE READ, and SIX of them were
     real required fields and are converted. In GovernanceMinutes.tsx: the reason
     for a correction to a published minute (which also folded in the server's
     ten-character rule, so a dead button stood for two different problems and
     named neither — the length is now checked on the press and refused in words);
     the meeting that confirmed the minutes; and the pasted transcript. In
     GovernanceMeeting.tsx: the words of a resolution, on the screen used live in
     the chamber; and the councillor and the nature of an interest on the
     declaration drawer, two required fields behind one dead button at the moment
     a councillor is declaring an interest out loud.

     The remaining FIVE in those two files are the other shapes and are commented
     in place: the publish gate on unconfirmed AI drafts and on an empty agenda or
     minutes (a visible sentence directly above, naming each item that is waiting —
     and db/residentmoduletest asserts that gate stays), "draft the wording" with
     no aligned transcript, and one `!access.meeting`, which is a permission rather
     than a field.

     Do not lower this by "converting" one of the rest: read its comment first.

     RE-READ FROM SCRATCH, all 69, in a later pass that took the claim above as
     something to check rather than believe — because the whole of this budget
     rests on one previous reader's judgement recorded in comments, and a
     comment saying "this one is fine" is exactly what a defect hides behind.
     Every site was opened and matched against the recognised shapes again, and
     ZERO were misclassified, so the number does not move. Three were looked at
     hardest and are worth naming, because they are the ones a future reader will
     also stop on: `!f.footerEnabled` in EmailLetterhead and `!sync.syncEnabled`
     in PublicHolidays are a TICK BOX switched off, and a tick box IS focusable,
     so the "nowhere to put a cursor" half of the shape does not apply to them —
     they stand on the other half, that there is no value being asked for, and
     the box that switched the block off is visible a few lines above; and
     `!access.meeting` in GovernanceMeeting is a PERMISSION, which is not one of
     the seven shapes by name but is the same thing as "not a field" for this
     purpose, and the rest of that screen's controls are absent for it too. */
  /* =========================================================================
   * EVERY GREY THIS APP PAINTS WITH, MEASURED.
   *
   * The resident app's muted grey was found at 4.451:1 on a brand-tinted
   * surface and closed: one token in brand.ts, chosen against the worst brand a
   * council can get past the brand gate, with db/residentmoduletest.js computing
   * its three ratios rather than remembering them.
   *
   * The STAFF app was left on its own literal, #5f6672, and the arithmetic is
   * the same arithmetic: brandEdge is the brand at 12% over white, so the
   * darkest fill any admissible brand can put on the screen is black at that
   * alpha, near #e0e0e0, and #5f6672 measures 4.38:1 there against the 4.5:1
   * small text needs. It passed on the supplier's teal (4.80), which is exactly
   * why it survived: the instance everybody looked at was never the one at risk.
   *
   * So two things are checked, and the second is the one that keeps it closed.
   *
   *   · ui.ts takes MUT from brand.ts rather than carrying a fourth copy of the
   *     number, so the gate and the paint cannot drift apart again.
   *
   *   · EVERY hard-coded text colour in the app is measured. A token nobody can
   *     reach is no use while ninety other sites type a hex straight into a
   *     style, which is what was there: #666 at 4.35, #5e6a7f at 4.14, and
   *     #7a828f at 3.88 on PLAIN WHITE, which fails whatever brand a council
   *     picks. The rule is applied to NEUTRAL colours — where the three channels
   *     are within 40 of each other — because those are the greys that land on
   *     panel fills; a status red or green is drawn on white or on its own
   *     status tint and is measured against white alone.
   * ======================================================================= */
  {
    const chan = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const lum = ([r, g, b]) => 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const rgb = (h) => { let t = h.replace('#', ''); if (t.length === 3) t = t.split('').map((c) => c + c).join('');
      return [0, 2, 4].map((i) => parseInt(t.slice(i, i + 2), 16)); };

    const uiSrc = code(read(path.join(WEB, 'ui.ts')));
    const brandSrc = code(read(path.join(WEB, 'brand.ts')));
    ok('The staff app takes its muted grey from the one token in brand.ts rather than typing a fourth copy of it',
      /export const MUT = (?:MUTED_TEXT|`var\(--lg-mut, \$\{MUTED_TEXT\}\)`);/.test(uiSrc)
      && /import\s*\{[^}]*\bMUTED_TEXT\b[^}]*\}\s*from\s*'\.\/brand'/.test(uiSrc),
      'ui.ts MUT = MUTED_TEXT');

    /* The alpha brandEdge is mixed at, read from the source rather than assumed,
       so raising it there recomputes this instead of leaving it quietly stale. */
    const edgeAlpha = Number((brandSrc.match(/brandEdge:\s*tint\(([0-9.]+)\)/) || [, '0.12'])[1]);
    const worstEdge = [0, 0, 0].map((v) => 255 * (1 - edgeAlpha) + v * edgeAlpha);

    /* Light text is light-on-dark: white on the brand menu, and the one JSON
       viewer that draws pale text on the INK panel. Measuring those against
       white would report a failure that is the opposite of the truth, and
       whether white on the brand is readable is already brandChecks' onBrand.
       Named rather than inferred, so a genuinely pale grey typed onto a white
       card cannot hide in the exemption. */
    const LIGHT_ON_DARK = new Set(['#fff', '#ffffff', '#eceef1']);
    const bad = [];
    const seen = new Map();
    for (const f of walk(WEB)) {
      if (!/\.(tsx|ts)$/.test(f)) continue;
      for (const m of code(read(f)).matchAll(/color:\s*'(#[0-9a-fA-F]{3,6})'/g)) {
        const hex = m[1].toLowerCase();
        if (LIGHT_ON_DARK.has(hex)) continue;
        const c = rgb(hex);
        const onWhite = ratio(c, [255, 255, 255]);
        const neutral = Math.max(...c) - Math.min(...c) <= 40;
        const onEdge = ratio(c, worstEdge);
        const why = onWhite < 4.5 ? `${onWhite.toFixed(2)}:1 on white`
          : (neutral && onEdge < 4.5) ? `${onEdge.toFixed(2)}:1 on the darkest admissible brand fill`
            : null;
        if (why && !seen.has(hex)) { seen.set(hex, why); bad.push(`${hex} (${why}, first in ${rel(f)})`); }
      }
    }
    ok('Every colour typed straight into a style in the staff app can actually be read: on white, and for the greys '
      + 'on the darkest fill any brand a council could choose would produce',
      bad.length === 0,
      bad.length ? bad.join('; ') : `${seen.size + 0} offenders, edge alpha ${edgeAlpha}, worst fill rgb(${worstEdge.map(Math.round).join(',')})`);
  }

  const SAVE_GAP_BUDGET = 68;

  const BUSY = /^(busy|saving|savingEm|savingG|savingAp|posting|working|loading|disabled|readOnly|!canEdit|!can\w*)$/;
  const buttonDisabled = /<button\b[^>]*\bdisabled=\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/g;
  let saveGaps = 0; const saveGapFiles = new Set();
  for (const f of walk(WEB)) {
    if (!/\.tsx$/.test(f)) continue;
    for (const m of code(read(f)).matchAll(buttonDisabled)) {
      const gaps = m[1].split('||').map((x) => x.trim())
        .filter((x) => /^!/.test(x) && !BUSY.test(x) && !/^!!?\w*(Err|err|Error)\b/.test(x));
      if (gaps.length) { saveGaps += gaps.length; saveGapFiles.add(rel(f)); }
    }
  }
  /* ========================================================================
   * AND NOW THE HALF THAT WAS STILL MISSING: A DEAD BUTTON THAT SAYS WHY.
   *
   * The budget above is not debt, and two earlier passes established that: none
   * of the sixty-nine is a required form field, every one is a legitimate
   * disabled state, and each is commented in place with which shape it is.
   *
   * What none of that fixed is the officer's own problem. The reason a button is
   * dead was in a sentence elsewhere on the screen, or in the button's own label
   * ("Pay 0 creditors"), or in a comment only a developer ever reads. SIXTY-EIGHT
   * OF THE SIXTY-NINE said nothing on the button itself, so an officer who
   * hovered the grey button got nothing back, and the one thing they were most
   * likely to do next was decide the screen was broken.
   *
   * So every one of them now carries a `title` naming the condition in the
   * officer's own terms: "Tick at least one creditor in the table below.",
   * "Nothing has been changed yet.", "The reconciliation does not balance yet,
   * so match the outstanding transactions first." That is a tooltip and it is
   * honest about being one: a disabled button is not focusable, so this helps
   * the officer who can see the button and not the one driving the page from the
   * keyboard, and for that second person the argument the earlier passes made
   * still stands, which is that the reason is in the label or in a visible
   * sentence beside it.
   *
   * NIL, AND IT STAYS NIL. A new disabled button arrives saying why, or it does
   * not arrive. This is cheap to satisfy and it is the difference between a
   * screen that looks broken and a screen that explains itself.
   * ===================================================================== */
  let mute = 0; const muteWhere = [];
  for (const f of walk(WEB)) {
    if (!/\.tsx$/.test(f)) continue;
    for (const m of code(read(f)).matchAll(buttonDisabled)) {
      const gaps = m[1].split('||').map((x) => x.trim())
        .filter((x) => /^!/.test(x) && !BUSY.test(x) && !/^!!?\w*(Err|err|Error)\b/.test(x));
      if (!gaps.length) continue;
      if (/\btitle=/.test(m[0])) continue;
      mute++; muteWhere.push(`${rel(f)}: disabled on ${gaps.join(' || ')}`);
    }
  }
  ok('Every button that goes dead on a missing value SAYS WHY on the button itself, so an officer who hovers it '
    + 'is told rather than left deciding the screen is broken',
    mute === 0,
    mute ? `${mute} silent dead button(s):\n     ${muteWhere.join('\n     ')}\n     `
      + 'Add title="…" naming the condition in the officer\'s terms, BEFORE the disabled attribute.'
      : `all ${saveGaps} of them carry a title`);

  ok(`${saveGaps} button(s) still say a field is required ONLY by going dead, and that may not go up`,
    saveGaps <= SAVE_GAP_BUDGET,
    saveGaps > SAVE_GAP_BUDGET
      ? `${saveGaps} across ${saveGapFiles.size} file(s), budget ${SAVE_GAP_BUDGET}. Every one of these is an officer `
        + 'looking at a grey button with no way to find out which box it is waiting for. Use require() and '
        + 'saveButton() from useDialogForm in Dialog.tsx, and lower SAVE_GAP_BUDGET in this file.'
      : `${saveGaps} of a budget of ${SAVE_GAP_BUDGET}, across ${saveGapFiles.size} file(s)`);

  /* And the helper has to still BE there, for the same reason the confirmation
     hook is checked above: a budget on the screens passes vacuously on the day
     somebody deletes the thing they were meant to be converted to. */
  const DIALOG = code(read(path.join(WEB, 'Dialog.tsx')));
  ok('Dialog.tsx states the required-field rule once — a visible marker and aria-required that agree, a legend, '
    + 'and a save button that names the missing field and moves the cursor into it rather than going dead',
    /const require = \(/.test(DIALOG) && /aria-required/.test(DIALOG)
      && /const saveButton = \(/.test(DIALOG) && /RequiredLegend/.test(DIALOG)
      && /export function useDiscardGuard/.test(DIALOG),
    'require, saveButton, RequiredLegend, useDiscardGuard');

  ok(`${privateChips.length} chip, badge or pill builder(s) are still private to a screen, and that may not go up`,
    privateChips.length <= CHIP_BUDGET,
    privateChips.length > CHIP_BUDGET
      ? `${privateChips.length} builders, budget ${CHIP_BUDGET}. Use StatusChip from ui.ts — pass `
        + '`color` to keep a council-configured colour exactly as it is — and lower CHIP_BUDGET in this file.'
      : `${privateChips.length} of a budget of ${CHIP_BUDGET}`);

  /* ---- RATCHET 4: the muted grey, written out instead of imported -------- */
  /* THE FINDING, and it is the smallest of the four by a long way: `MUT` has
     been the one muted-text token since the contrast pass, 148 files import it —
     and the same six characters were ALSO typed out as a literal 402 times, 396
     of them as a bare '#5f6672' in a style object. It is purely cosmetic: every one of the 402
     painted exactly the colour the token painted, so nothing on any screen was
     wrong AT THE TIME — and that is the sentence this ratchet existed to stop
     anybody believing twice. The token has since moved: MUT is now brand.ts's
     shared MUTED_TEXT, because #5f6672 measures 4.38:1 on the darkest fill an
     admissible brand can produce. Every literal left behind would have stayed on
     the old colour and quietly failed for a council with a dark brand. Cosmetic
     is what a duplicated constant looks like right up until the constant moves. That is precisely why it survived four passes that each converted
     only the files they already had open.

     IT IS STILL WORTH A RATCHET, for one reason: MUT is the token that MOVES.
     It moved once already, from #6b7280 to #5f6672, because the old value
     measured 3.11:1 behind a column header and WCAG 1.4.3 asks 4.5:1 for small
     text. A literal does not follow it. So the next time a council's audit says
     the muted grey has to darken again, the literals stay behind at a value that
     fails, and they stay behind INVISIBLY, because they are the right colour
     today and nothing renders differently until the token changes.

     402 → 25. The 377 that went in this pass were a mechanical substitution and
     nothing else on the line was touched, so nothing anywhere changed colour.
     Seven of them were not `'#5f6672'` in a style object and are worth naming
     because the next sweep will meet them again: three are `fill="#5f6672"` on
     an <svg><text> in DashKit, one is `<Badge color="#5f6672">`, and three more
     are inside the ProcessExport print stylesheet, which is a template literal
     and so takes `${MUT}`. Two files needed handling rather than substituting:
     OfflineIndicator imported nothing from the kit at all and now imports this
     one token (a colour is not furniture), and SystemHealth has its OWN `MUT`,
     a different grey, on fifteen lines that are none of this sweep's business —
     so the kit's token comes in there as `MUT_TOKEN`.

     WHAT IS LEFT IS NOTHING. The last twenty-five went when the token itself
     moved: #5f6672 measures 4.38:1 on the darkest fill an admissible brand can
     produce, so every site still typing it out was carrying a colour that fails
     for a council with a dark brand, and converting them was no longer tidying
     but the fix. MUT now points at brand.ts's one token, and the check above
     measures every hex in the app rather than only this one.

     THE FLOOR IS ZERO AND IT IS REACHED. Leave the budget at 0; a literal
     reappearing is a real regression and this is what says so.

     COUNT ONLY THIS COLOUR. It is tempting to widen this to every hex in
     apps/web/src, and that is the way to make sure it is never driven to zero:
     the app legitimately holds literal colours (the environment chip's #a4004b
     is documented as one, the semantic tones are hexes by definition), so a
     mixed budget can only ever be "roughly this many" and stops being read.
     One token, one number, and the number's floor is 0.
     LOWER IT as you convert a file. Never raise it. */
  const MUT_LITERAL_BUDGET = 0;

  /* The token has to still BE there, for the same reason useFlash and StatusChip
     are checked at the top of this section: a budget on the screens passes
     vacuously on the day somebody deletes what they were meant to convert to. */
  ok('ui.ts still exports the one muted-text token, so there is something for the literals to become',
    /export const MUT = (?:MUTED_TEXT|`var\(--lg-mut, \$\{MUTED_TEXT\}\)`);/.test(UI), 'MUT = the shared token in brand.ts');

  let mutLiterals = 0; const mutLiteralFiles = new Set();
  for (const f of walk(WEB)) {
    if (/[/\\]ui\.ts$/.test(f)) continue;             // where the token is DEFINED
    const n = [...code(read(f)).matchAll(/#5f6672/gi)].length;
    if (n) { mutLiterals += n; mutLiteralFiles.add(`${rel(f)} (${n})`); }
  }
  ok(`${mutLiterals} place(s) still write the muted grey out as a literal instead of importing it, and that may not go up`,
    mutLiterals <= MUT_LITERAL_BUDGET,
    mutLiterals > MUT_LITERAL_BUDGET
      ? `${mutLiterals} across ${mutLiteralFiles.size} file(s), budget ${MUT_LITERAL_BUDGET}: ${[...mutLiteralFiles].join(', ')}. `
        + 'Import MUT from ui.ts and use the token — it is the same colour today and it is the one that moves when a '
        + 'contrast audit says the muted grey has to darken. Then lower MUT_LITERAL_BUDGET in this file, and never raise it.'
      : `${mutLiterals} of a budget of ${MUT_LITERAL_BUDGET}, across ${mutLiteralFiles.size} file(s)`);

  /* ---- AND NONE OF THE FOUR CAN PASS BY MEASURING NOTHING ----------------- */
  /* A budget read as `<=` and a floor read as `=== 0` have the same failure mode
     and it is the quietest one in this file: if the PATTERN stops matching, the
     count falls to zero and the assertion goes green while the thing it was
     counting is still on every screen. There is no way to tell that apart from a
     successful conversion pass by reading the output, which is exactly the
     position the comment stripper's blind spot put every one of these numbers in.
     Nothing here is hypothetical: `<button` becoming a styled `<Button`, or
     `setTimeout(() => setMsg(null), 4000)` being written with a named handler
     instead of an arrow, would each silently retire a ratchet.

     So each pattern is shown one example of the shape it exists to count, written
     out here rather than found in the app, and has to still recognise it. A fresh
     RegExp per test because all four carry /g and would otherwise carry their
     lastIndex from the sweep above. The count section below has the same guard in
     its own idiom (`countCalls > 12`), which is where this idea comes from. */
  /* ---- RATCHET 5: a tab strip rolled by hand ------------------------------
     THE FINDING. ScreenTabs.tsx was written to fix one screen and its header
     names the three things every hand-rolled copy got wrong: no tablist and no
     tabpanel (so a screen reader announces "tab" with no set, no position and
     no "3 of 5", and the panel below belongs to nothing), no arrow keys, and
     nothing remembered. There were eleven copies. Nine wore `role="tab"` or
     `role="tablist"` without the rest of the pattern, which is worse than
     plain buttons — it tells an assistive technology it is looking at a tab
     set and then withholds everything that makes one navigable — and the other
     two were rows of S.segBtn buttons generated by a .map with a setter in the
     onClick, which is the same strip with the claim left off.

     THE FLOOR IS ZERO AND IT IS REACHED. A tab role outside ScreenTabs.tsx is
     a regression, not a style choice, so this is not a budget to be raised: the
     component is there, it is imported by a dozen screens, and a twelfth copy
     is somebody not having found it. Every genuine non-tab use of S.segBtn
     survives untouched — a filter row, a person/business choice, a date-format
     selector with aria-pressed — because none of them claims to be a tab. */
  const TAB_ROLE_BUDGET = 0;
  const tabRole = /role=["'](?:tab|tablist)["']/g;
  /* A GENERATED STRIP WITH THE CLAIM LEFT OFF: a .map whose body draws an
     S.segBtn button whose onClick calls a setter. That is a tab strip in every
     respect except the one that would have told anybody. */
  const segStrip = /\.map\(\([^)]*\)\s*=>\s*(?:\()?\s*<button[^>]*onClick=\{\(\)\s*=>\s*set\w+\([^>]*S\.segBtn\(/g;
  /* AND THE SHAPE WITH NEITHER THE ROLE NOR THE SHARED STYLE: three or more
     buttons in one file whose onClick sets which view is showing to a STRING
     LITERAL. Disposal drew its five queues that way, out of ghost buttons, so
     it claimed nothing at all — which made it invisible to both patterns above
     while being the heaviest hand-rolled strip in the app.

     THE LITERAL IS WHAT KEEPS THIS HONEST, and it is why the first draft of
     this check was wrong. `onClick={() => setView(c.id)}` on a list of saved
     views, and a single cross-link that sends somebody to another tab
     (`setTab('records')` from the details panel), are both a button that sets
     the view and neither is a tab strip. A strip's buttons name their panels:
     three or more literals in one file is a set of views being chosen between,
     and two is a toggle. */
  const viewButtons = /<button[^>]*onClick=\{\(\)\s*=>\s*(?:\{\s*)?set(?:Tab|View|T)\(\s*['"]/g;

  ok('ScreenTabs.tsx is still the one place a tab strip is built, so there is something for a hand-rolled one to become',
    /role="tablist"/.test(read(path.join(WEB, 'ScreenTabs.tsx')))
    && /role="tabpanel"/.test(read(path.join(WEB, 'ScreenTabs.tsx')))
    && /ArrowRight/.test(read(path.join(WEB, 'ScreenTabs.tsx'))),
    'tablist, tabpanel and the arrow keys, in one component');

  let handRolled = 0; const handRolledFiles = new Set();
  for (const f of walk(WEB)) {
    if (!/\.tsx$/.test(f)) continue;
    if (/[/\\]ScreenTabs\.tsx$/.test(f)) continue;      // where the pattern is DEFINED
    const src = code(read(f));
    const views = [...src.matchAll(viewButtons)].length;
    const n = [...src.matchAll(tabRole)].length + [...src.matchAll(segStrip)].length
      + (views >= 3 ? 1 : 0);
    if (n) { handRolled += n; handRolledFiles.add(`${rel(f)} (${n})`); }
  }
  ok(`${handRolled} tab strip(s) are still rolled by hand instead of going through ScreenTabs, and that may not go up`,
    handRolled <= TAB_ROLE_BUDGET,
    handRolled > TAB_ROLE_BUDGET
      ? `${handRolled} across ${handRolledFiles.size} file(s), budget ${TAB_ROLE_BUDGET}: ${[...handRolledFiles].join(', ')}. `
        + 'Use ScreenTabs from ScreenTabs.tsx — it carries the tablist, the tabpanel, the arrow keys, Home and End, '
        + 'the roving tabindex and the remembered tab. A role="tab" without those tells a screen reader it is looking '
        + 'at a tab set and then withholds everything that makes one navigable, which is worse than plain buttons.'
      : `${handRolled} of a budget of ${TAB_ROLE_BUDGET}, across ${handRolledFiles.size} file(s)`);

  const controls = [
    ['the confirmation timer', timer, "setTimeout(() => setMsg(null), 4000)"],
    ['a private chip builder', chipDecl, "function StatusBadge({ s }: { s: string }) {"],
    ['a dead save button', buttonDisabled, "<button style={S.btn} disabled={!name.trim() || busy} onClick={save}>Save</button>"],
    ['the muted grey literal', /#5f6672/gi, "style={{ color: '#5f6672' }}"],
    ['a hand-rolled tab role', tabRole, '<button type="button" role="tab" aria-selected={tab === k}>{label}</button>'],
    ['a generated segmented strip', segStrip,
      "{TABS.map((x) => <button key={x.key} onClick={() => setTab(x.key)} style={S.segBtn(tab === x.key)}>{x.label}</button>)}"],
    ['a row of view buttons', viewButtons,
      "<button style={tabBtn('holds')} onClick={() => setTab('holds')}>Holds</button>"],
  ];
  const blindPatterns = controls
    .filter(([, re, example]) => !new RegExp(re.source, re.flags.replace('g', '')).test(example))
    .map(([what]) => what);
  ok('Each of the five ratchets above still RECOGNISES the shape it counts, so none of them can report zero '
    + 'because its pattern stopped matching rather than because the screens were converted',
    blindPatterns.length === 0,
    blindPatterns.length
      ? `${blindPatterns.join(', ')}: the pattern no longer matches the shape it is meant to count, so its budget is `
        + 'measuring nothing. Fix the pattern before you believe the number beside it.'
      : 'timer, chip, save button, muted grey and all three hand-rolled tab shapes, each against a written-out example');
}

/* =============================================================================
 * A CAPPED REGISTER STILL HAS TO SAY SO WHEN ITS COUNT FAILS.
 *
 * About forty read endpoints cap their results at 200, 300 or 500 rows and the
 * grid then filters and pages THOSE rows in the browser, so an officer types a
 * filter, is told "Page 1 of 1, 3 records", and concludes the record does not
 * exist. Eighteen registers were given a separate `/count` endpoint and the
 * shared `CappedRegisterNotice` that admits it.
 *
 * THE DEFECT THIS SECTION EXISTS FOR. Every one of those eighteen asked for its
 * count as `.catch(() => setCount(null))`, and `null` means "not asked yet", so
 * `isCapped(null)` was false and A FAILED COUNT REMOVED THE NOTICE ENTIRELY.
 * The register went straight back to presenting 500 of 40,000 rows as though
 * that were the whole register — the original defect, restored in full by any
 * count failure, in seventeen of the eighteen places it had been fixed. Several
 * of those counts also carry the money aggregates, which disappeared with them.
 *
 * WHY THIS NEEDS A GATE ASSERTION AND NOT A TEST. A count whose failure is
 * discarded is invisible to a passing suite twice over: no table in the demo
 * dataset reaches five hundred rows, so the cap never bites; and the count does
 * not fail in a test, so the discard never runs. The defect only exists on a
 * council with real data at the moment a second request refuses — which is the
 * moment the officer most needs telling that the register is short. So the shape
 * is asserted in the source instead: every count endpoint call is read, and its
 * catch has to hand the failure on rather than throw it away.
 * ===========================================================================*/
section('A capped register says so even when the count that sizes it fails');
{
  const NOTICE = code(read(path.join(WEB, 'CappedRegisterNotice.tsx')));

  /* The three-state vocabulary has to still BE there, for the same reason the
     confirmation hook is checked above: a budget on the screens passes vacuously
     on the day somebody deletes the helper they were meant to call. */
  ok('CappedRegisterNotice.tsx states all THREE sizes a register can be in — counted, count refused, not asked '
    + 'yet — so a screen has somewhere to put a count failure other than the bin',
    /export function countUnavailable\(/.test(NOTICE)
      && /export function countRead\(|export function countRead</.test(NOTICE)
      && /export function isCapped\(/.test(NOTICE)
      && /export const COUNT_UNREAD/.test(NOTICE),
    'countUnavailable, countRead, isCapped, COUNT_UNREAD');

  /* And `isCapped` has to still treat a count that did not answer as capped. The
     cap is a property of the ENDPOINT and applies whether or not the count came
     back; only the total is missing. Reverting this one line is exactly how the
     notice disappeared in the first place, and it looks like a simplification. */
  ok('A register whose count could not be read is still treated as capped, because the cap belongs to the endpoint '
    + 'and only the TOTAL was missing',
    /size\.total == null\) return true;/.test(NOTICE),
    'isCapped returns true when the total is unknown');

  /* The notice's live region is mounted whether or not there is anything in it.
     role="status" only announces a CHANGE to something already in the
     accessibility tree, so a region inserted together with its own text
     announces nothing — the MESSAGE is what is conditional, never the region. */
  ok('The truncation notice mounts its live region before it has anything to say, so a register that grows past '
    + 'the cap while the screen is open is actually announced',
    /<div role="status" aria-live="polite">/.test(NOTICE) && /isCapped\(count, shown\) \? \(/.test(NOTICE),
    'region unconditional, contents conditional');

  /* THIS IS AT THE FLOOR, so the assertion is `=== 0` rather than `<=`, which is
     what the instruction on the budgets above says to do when one gets there.
     The history, because the number is the point: 26 count call sites across 18
     files, and every single one of them discarded its failure. If this goes
     non-zero a register has gone back to answering a refused count with silence.
     DO NOT RAISE IT.
     Re-measured against the corrected comment stripper and still at the floor:
     see the re-baseline note in the ratchet section above for the working. */
  const COUNT_DISCARD_BUDGET = 0;

  // `api.thingCount(…)`, `gov.reportsCount(…)`, and the one register that reads
  // its count through the generic `live('GET', '…/count')` helper.
  const COUNT_CALL = /\b(?:api|gov|proc|hr|rec)\.[A-Za-z0-9_$]*Count\s*\(|live\(\s*'GET',\s*'[^']*\/count'/g;
  const discarded = []; const countFiles = new Set(); let countCalls = 0;
  for (const f of walk(WEB)) {
    if (!/\.tsx$/.test(f)) continue;
    const src = code(read(f));
    for (const m of src.matchAll(COUNT_CALL)) {
      /* The rest of the statement: to the first `;` outside any brackets. The
         brackets are tracked rather than the line, because two of these are a
         ternary spanning the call — `(mine ? gov.myActionsCount() :
         gov.actionsCount()).then(setCount).catch(…)`. */
      let depth = 0; let end = src.length;
      for (let j = m.index; j < src.length; j++) {
        const c = src[j];
        if (c === '(' || c === '{' || c === '[') depth++;
        else if (c === ')' || c === '}' || c === ']') depth--;
        else if (c === ';' && depth <= 0) { end = j; break; }
      }
      const stmt = src.slice(m.index, end);
      countCalls++; countFiles.add(rel(f));
      if (!/\.catch\s*\(/.test(stmt)) { discarded.push(`${rel(f)}: ${m[0]} has no catch at all`); continue; }
      if (!/countUnavailable/.test(stmt)) discarded.push(`${rel(f)}: ${stmt.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
  ok(`All ${countCalls} count endpoint call(s) across ${countFiles.size} register screen(s) HAND THEIR FAILURE ON, `
    + 'so a register that could not be sized still admits it is capped instead of going quiet',
    countCalls > 12 && discarded.length === COUNT_DISCARD_BUDGET,
    discarded.length === 0
      ? (countCalls > 12
        ? `${countCalls} call(s), none discarded, and this assertion is === 0`
        : `only ${countCalls} count call(s) found — the pattern above has stopped matching, fix the check`)
      : `${discarded.length} count failure(s) thrown away: ${discarded.join(' | ')}. A count that lands in `
        + '`setCount(null)` reads as "not asked yet" and takes the whole truncation notice off the screen, which is '
        + 'the capped-register defect restored. Use countUnavailable() from CappedRegisterNotice.tsx in the catch, and '
        + 'do NOT raise COUNT_DISCARD_BUDGET: it is at the floor.');
}

/* =============================================================================
 * A COMMITTEE CANNOT LOSE THE SCREEN ITS MEMBERSHIP IS MAINTAINED ON, AND THE
 * EX OFFICIO SWITCH CANNOT QUIETLY CHANGE MEANING.
 *
 * ---- WHY THIS IS A RATCHET AND NOT A TEST -----------------------------------
 *
 * Committee membership IS the entitlement to a closed session. A councillor may
 * read the confidential pack of a published meeting of a committee they are a
 * member of, and nothing else grants it — so `property.committee_member` is the
 * one table in this product whose rows hand out access to confidential papers.
 * db/governancetest.js proves what the API does with those rows, exhaustively,
 * against the real endpoints. What no behavioural suite can see is whether a
 * council can SEE and MAINTAIN them: an entitlement nobody can look at or change
 * is not an entitlement, it is a hazard, and the product shipped for months with
 * no screen for it at all. A register that quietly loses its tab, or a membership
 * list that quietly stops showing the ended appointments, fails nothing.
 *
 * ---- THE TWO RULINGS BEING PINNED -------------------------------------------
 *
 *   1. A serving councillor may read a published meeting's confidential pack for
 *      the committees they are a member of, and a councillor who is not a member
 *      is shown the meeting with its public agenda and a sentence saying so.
 *   2. The MAYOR is an ex officio member of every committee whose ex officio
 *      setting is on, WITHOUT appearing in its member list. The DEPUTY MAYOR is
 *      not.
 *
 * Ruling 2 is the one that can change meaning without changing behaviour. Turning
 * the switch off is a real decision with a real consequence — the Mayor then reads
 * that committee's pack only if she is appointed to it — and a control that stops
 * saying so becomes a tick box somebody flips while tidying up a form. So the
 * consequence sentence is asserted here, the same way Dialog.tsx's `consequence`
 * prop is required rather than optional.
 *
 * Three properties, then: the register is reachable, the membership screen shows
 * the ENDED appointments and takes "entitled today" from the SERVER, and the ex
 * officio switch states its consequence and is gated on governance.confidential.
 * ===========================================================================*/
section('A committee cannot lose its membership screen, and the ex officio switch says what it does');
{
  const GW = code(read(path.join(WEB, 'GovernanceWorkspace.tsx')));
  const API_TS = code(read(path.join(WEB, 'api.ts')));

  /* ---- 1. The register is a tab, and the tab opens the register ----------- */
  /* Section 6 above already proves that every key in GOVERNANCE_TABS is offered
     by the menu, because the governance group is built by spreading that array.
     So asserting the tab is declared AND rendered is enough to make the screen
     reachable — the two halves of the same defect, from both sides. */
  ok('Committees is a tab of Council Meetings, beside Elected Members, so the register that grants access to a '
    + 'closed session is reachable from the menu',
    /\{\s*key:\s*'committees',\s*label:\s*'Committees'\s*\}/.test(GW)
      && /view === 'committees' && <CommitteeRegister/.test(GW),
    'GOVERNANCE_TABS declares it and the workspace renders it');

  /* And it is a real register with a real load-failure state. "No committees yet"
     printed over a refused read would say a council has no committees, on the
     screen that decides who reads its confidential papers. */
  ok('…and it is a DataGrid that can say the read FAILED rather than drawing its empty state over a refusal',
    /gridId="gov:committees"[\s\S]{0,400}?error=\{rowsErr\}/.test(GW)
      && /setRows\(\[\]\); setRowsErr\(errText\(e\)\)/.test(GW),
    'gov:committees passes a real error state and empties its rows on failure');

  /* ---- 2. The membership, including the appointments that have ended ------ */
  /* `all=1` is the whole point. The question a council is asked afterwards is who
     was entitled to read a paper ON THE NIGHT, and a screen showing only the
     current members answers it with today's answer. */
  ok('The committee record reads its membership with the ENDED appointments included, because "who was entitled on '
    + 'the night" cannot be answered from today\'s members',
    /gov\.committeeMembers\(row\.id, true\)/.test(GW),
    'committeeMembers(id, all=true)');

  /* There is no delete anywhere in this surface, and there must not be one. An
     appointment is ended by its date or closed by clearing isCurrent; a deleted
     row cannot answer a GIPA application about a meeting held two years ago. */
  const committeeClient = (API_TS.match(/committees:\s*\(all = false\)[\s\S]*?updateCommitteeMember:[\s\S]*?\n\n/) || [''])[0];
  ok('…and nothing in the committee client deletes an appointment: it is ended by its date, or closed at once',
    !!committeeClient && !/DELETE/.test(committeeClient) && /updateCommitteeMember/.test(committeeClient)
      && !/deleteCommittee|removeCommitteeMember/.test(API_TS),
    committeeClient ? 'no DELETE in the committee client' : 'the committee client could not be found in api.ts');

  /* ---- 3. "Entitled today" is the SERVER's answer ------------------------- */
  /* The API computes `isEntitledNow` with the same date test the councillor's own
     pack route applies. A screen that worked it out from start_date and end_date
     would be a SECOND copy of the rule, free to tell a governance officer that a
     councillor is entitled to a paper they cannot open, or the reverse. */
  const readsServerAnswer = (GW.match(/\bisEntitledNow\b/g) || []).length >= 3;
  const derivesItself = /(startDate|endDate)[^\n]{0,40}(Date\.now\(\)|new Date\()/.test(GW)
    || /(Date\.now\(\)|new Date\()[^\n]{0,40}(startDate|endDate)/.test(GW);
  ok('Who is entitled TODAY is read from the server\'s own isEntitledNow, never worked out again in the browser from '
    + 'the appointment dates',
    readsServerAnswer && !derivesItself,
    readsServerAnswer
      ? 'grouped and labelled on isEntitledNow'
      : 'isEntitledNow is no longer what the membership is grouped and labelled by — a second copy of the entitlement '
        + 'rule in the browser can disagree with the one that decides what a councillor may open');

  /* ---- 4. The ex officio ruling, in words, with its consequence -----------
   *
   * This check used to require the browser to find the Mayor itself, with
   * `councillors.find((c) => c.isMayor)`. That was the wrong half of the right
   * idea. The screen has to NAME her, which it still does; but a browser-side
   * lookup over the elected members register answered a question it could not
   * answer correctly, because `isMayor` alone says nothing about whether that
   * person is still SERVING. It named a Mayor whose term had ended, and said
   * "the Mayor" over a vacant office.
   *
   * The server now answers it: `exOfficioMayorName` is the councillor flagged
   * Mayor who still passes `gov_serving_councillor_id`, and
   * `mayorExOfficioEntitled` is the setting AND somebody it actually entitles.
   * So the assertion moves to the server's field. The INTENT is unchanged and is
   * the reason this check exists: an officer counting heads before a closed
   * session must be told who is entitled, never left to infer an entitlement
   * from an absence from the member list. */
  ok('The committee record NAMES the sitting Mayor as an ex officio member rather than leaving an officer to infer an '
    + 'entitlement from her absence from the member list, and takes WHO that is from the server rather than looking for a '
    + 'councillor flagged Mayor in the browser, which cannot tell whether she is still serving',
    /exOfficioMayorName|mayorExOfficioEntitled/.test(GW) && /entitled ex officio/.test(GW)
      && !/councillors\.find\(\(c\) => c\.isMayor\)/.test(GW),
    /councillors\.find\(\(c\) => c\.isMayor\)/.test(GW)
      ? 'the browser is looking for the Mayor itself again. isMayor does not say whether she is serving, so this names a '
        + 'councillor whose term may have ended. Use exOfficioMayorName and mayorExOfficioEntitled from the committee read.'
      : 'named from the server\'s exOfficioMayorName, and marked ex officio at the head of the membership');

  ok('…and the Deputy Mayor is named as the office this does NOT extend to, which is the half of the ruling that is '
    + 'most often got wrong',
    /isDeputyMayor\)/.test(GW) && /Deputy Mayor is not/.test(GW),
    'the Deputy is named, and said not to be ex officio');

  /* The switch. Both halves: the consequence, and the permission. */
  ok('Turning the ex officio membership off STATES ITS CONSEQUENCE — that the Mayor then reads that committee\'s '
    + 'confidential pack only if she is appointed to it like anybody else',
    /only if she is appointed to it like anybody else/.test(GW)
      && /without being appointed and without appearing in the membership/.test(GW),
    'the consequence is on the control, both ways round');

  ok('…and the switch, and every membership change, need governance.confidential AS WELL AS governance.edit, because '
    + 'you should not be able to hand out access to papers you are not allowed to read yourself',
    /const mayMaintain = access\.edit && access\.confidential;/.test(GW)
      && (GW.match(/<WhyNotYours/g) || []).length >= 2
      && /governance\.confidential<\/b> permission as well as governance\.edit/.test(GW),
    'gated on both, and an officer without it is told why rather than shown a control that would refuse them');

  /* ---- 5. The committee picker on a meeting ------------------------------- */
  /* One rule, in one place, for whether a meeting belongs to a committee — the
     same rule MeetingService.assertCommitteeFits and migration 0269's trigger
     enforce. Two copies of it in the browser could disagree about whether the
     officer is even ASKED, which is how a meeting reaches the trigger and comes
     back as a refusal nobody can act on. */
  const CHROME_TS = code(read(path.join(WEB, 'GovernanceChrome.tsx')));
  const GM = code(read(path.join(WEB, 'GovernanceMeeting.tsx')));
  ok('Whether a meeting belongs to a committee is decided in ONE place for both the form that creates a meeting and '
    + 'the meeting\'s own screen, and it is the category rule the API and the trigger enforce',
    /export const committeeFit = \(category/.test(CHROME_TS)
      && /category === 'committee' \? 'required' : category === 'extraordinary' \? 'optional' : 'never'/.test(CHROME_TS)
      && /committeeFit\(/.test(GW) && /committeeFit\(m\.category\)/.test(GM),
    'committeeFit in GovernanceChrome, used by both screens');

  /* A committee meeting with no committee is the original defect in one row: every
     serving councillor entitled to its closed session. So the picker is a REQUIRED
     field there, and it is not offered at all where the server would refuse it. */
  ok('…so a committee meeting is asked which committee it is a meeting of as a REQUIRED field, and an ordinary meeting '
    + 'or a workshop is not offered the question at all',
    /fit === 'required'[\s\S]{0,600}?require\('committeeId', 'Which committee'/.test(GW)
      && /committeeId: fit === 'never' \? undefined/.test(GW),
    'required where the category requires it, and never posted where the category forbids it');

  /* ---- 6. What publication tells the officer ------------------------------ */
  /* `councillorsNotEntitled` is not a failure and it is the most useful number on
     the response: a wrong membership shows up here, at publication, instead of
     days later as a phone call from a councillor who cannot open a paper. It was
     reported nowhere, and neither was `councillorsUnreachable`, which IS a
     failure. */
  ok('Publishing an agenda or minutes reports how many councillors were notified, how many were NOT ENTITLED, and how '
    + 'many were unreachable, so a wrong committee membership is found at publication rather than by telephone',
    /export function councillorsSaid\(r: any\)/.test(CHROME_TS)
      && /councillorsNotEntitled/.test(CHROME_TS) && /councillorsUnreachable/.test(CHROME_TS)
      && /councillorsSaid\(/.test(GM)
      && /councillorsSaid\(r\)/.test(code(read(path.join(WEB, 'GovernanceMinutes.tsx')))),
    'one sentence builder, used by the agenda and by both minutes publications');
}

/* =============================================================================
 * THE DASHBOARD KIT, AND THE RULES A CHART IN IT HAS TO KEEP
 *
 * Seventeen files import DashKit and six module dashboards are built from the
 * same skeleton, so a rule that holds in the kit holds seventeen times and a
 * rule broken in one screen is a rule about to be copied. None of these is a
 * server behaviour and none of them can fail an ordinary test: a chart with no
 * text alternative renders perfectly, a value painted in a 3:1 mark colour
 * renders perfectly, a hand-picked hex beside a validated palette renders
 * perfectly, and a KPI row with a two-tile hole in it renders perfectly at
 * every width except the one nobody opened. They are asserted here because the
 * only other way to find them is for somebody to look at the screen.
 * ===========================================================================*/
section('Dashboards: a chart has a table, a figure wears ink, and a colour comes from the palette');
{
  const DK_SRC = read(path.join(WEB, 'DashKit.tsx'));
  const DK = code(DK_SRC);
  const SRW = code(read(path.join(WEB, 'ServiceRequestsWorkspace.tsx')));
  /* The dashboard's own region, bounded by the next FUNCTION rather than by the
     comment above it: code() strips comments, so an anchor written as a comment
     is an anchor that is not there by the time this reads the file, and the
     slice silently becomes the rest of the workspace. */
  const srDash = SRW.slice(SRW.indexOf('function Dashboard'), SRW.indexOf('function RequestList'));

  ok('The shared dashboard kit is readable and still holds the pieces every module board is built from',
    DK.length > 10000 && /export function AreaTrend\b/.test(DK) && /export function KpiTiles\b/.test(DK)
      && srDash.length > 2000,
    DK.length + ' characters of kit, ' + srDash.length + ' of dashboard');

  /* A TEXT ALTERNATIVE THAT IS ONLY AN ARIA-LABEL IS NOT A TABLE VIEW. The
     label on the <svg> says what the picture IS and gives each line's latest
     value; it does not let anybody read the series, and the hover tooltip that
     does is mouse-only — so a keyboard user, a screen-reader user and anybody
     who simply wants July's figure all end up with a summary where the numbers
     should be. */
  ok('The kit offers a real table view of a chart’s own numbers, as a <table> with a caption and row headers, '
    + 'so a chart is never the only way to read its data',
    /export function ChartTable\b/.test(DK) && /<table\b/.test(DK) && /<caption/.test(DK)
      && /scope="row"/.test(DK) && /scope="col"/.test(DK),
    'ChartTable, with a caption and both header scopes');

  /* SLICED TO THE CARD, not measured in characters.
     This was `<AreaTrend[\s\S]{0,900}?<ChartTable`, a proximity window standing
     in for "in the same card". It broke when the Service performance card was
     folded into the volume card, which put a sentence and a figures strip
     between the chart and its table view and pushed them 4,600 characters apart,
     nearly all of it comment. Widening the number would have been the wrong
     repair twice over: a five-thousand-character window no longer means "the
     same card" at all, and the next person to write a paragraph breaks it again.
     So it asks the question it meant: take the volume card, from its own
     <DashCard> to its close, and require the chart AND its table twin to be
     inside it. */
  const volumeCard = (() => {
    const open = srDash.indexOf('<DashCard title={`${noun} volume`}');
    if (open < 0) return '';
    const close = srDash.indexOf('</DashCard>', open);
    return close < 0 ? '' : srDash.slice(open, close);
  })();
  ok('…and the Service Requests board, which owns the kit’s biggest chart, actually ships one',
    /<AreaTrend\b/.test(volumeCard) && /<ChartTable\b/.test(volumeCard) && /aria-expanded=\{open\}/.test(DK),
    volumeCard ? 'the volume chart carries its table twin, inside the same card, behind a real disclosure button'
      : 'THE VOLUME CARD WAS NOT FOUND — has it been renamed?');

  /* A FIGURE IS TEXT AND WEARS A TEXT COLOUR. The end-of-line values on the
     trend chart were painted in the series colour, which turns a 3:1 mark
     colour into 3:1 body text. The ringed dot beside the number is the mark and
     is what carries the identity; the number itself is ink. */
  const areaTrend = DK.slice(DK.indexOf('export function AreaTrend'));
  ok('No value on the trend chart is painted in its series colour — the mark carries the identity and the number '
    + 'is ink, so a figure is never less readable than the words beside it',
    !/<text[^>]*fill=\{s\.color\}/.test(areaTrend) && !/<text[^>]*fill=\{series\[[^\]]*\]\.color\}/.test(areaTrend),
    'no <text> in AreaTrend fills from a series colour');

  /* THE PALETTE IS A SET THAT WAS VALIDATED TOGETHER. A hex typed in beside it
     has been through nothing: the teal this replaced measures 0.076 chroma
     against a white card, under the floor at which a colour still reads as a
     colour rather than as grey. */
  /* Matched on the trailing comma, which is what separates a colour handed to a
     MARK (`color: SERIES.blue,` in a meter's parts, `sparkColor: …`) from ink
     set in an inline style (`style={{ color: '#1f2430' }}`). Marks are what the
     palette governs; body text is not a series. */
  ok('Every series colour on the Service Requests board comes from the validated palette rather than from a hex '
    + 'somebody chose, so no mark on it has skipped the colour checks',
    !/\bcolor: '#[0-9a-fA-F]{6}',/.test(srDash) && !/sparkColor: '#/.test(srDash),
    'no literal hex on any mark in the dashboard');

  /* ORDERED CATEGORIES ARE A MAGNITUDE, NOT A SET OF IDENTITIES, so they are
     drawn on one hue stepped light to dark. The ramp is recorded in the kit
     together with the validator run that chose it and the candidates that
     failed, because the next person to need one should re-use it rather than
     re-derive it. */
  /* WHAT THIS ASKS, AND WHAT IT STOPPED ASKING.
     It required RAMP.orange on the Service Requests board specifically, which
     was right while that board drew its ordered bands as a sequential COLOUR
     encoding. The rebuilt board draws them as a bar list, where the bar LENGTH
     carries the magnitude and the colour carries nothing, so one flat palette
     hue is the honest encoding and a ramp would be decoration.

     The rule underneath both is the one worth holding, and it is what is asked
     now: an ordered set is never drawn as a set of CATEGORICAL IDENTITIES, and
     status tokens are never borrowed for it. So the bands must be one hue, and
     that hue must come from the palette. The validated ramp stays in the kit,
     with its validator run recorded, for the next sequential encoding that
     needs one — losing it would mean the next person re-derives it, and the two
     candidates that failed are written down there precisely so nobody does. */
  const ageBands = (() => {
    const open = srDash.indexOf('const ageRows: BarRow[]');
    if (open < 0) return '';
    const close = srDash.indexOf('];', open);
    return close < 0 ? '' : srDash.slice(open, close);
  })();
  const bandColour = (() => {
    const m = /<BarList rows=\{ageRows\}[^/]*?color=\{([^}]+)\}/.exec(srDash);
    return m ? m[1].trim() : '';
  })();
  ok('Ordered bands (age, tiers, stages) are drawn on ONE palette hue or the kit’s validated ramp, never as a set '
    + 'of categorical identities, and the status tokens stay reserved for state',
    /export const RAMP\b/.test(DK) && /--ordinal/.test(DK_SRC)
      && !!ageBands && !/DASH_CAT/.test(ageBands) && !/STATUS\./.test(ageBands)
      && (/^SERIES\./.test(bandColour) || /^RAMP\./.test(bandColour)),
    `the validated ramp is still in the kit; the age bands are one hue, ${bandColour || 'none found'}`);

  /* A ROW THAT LEAVES A HOLE. `auto-fit` fits as many columns as it can and
     leaves whatever does not divide evenly as empty cells: six tiles at a
     1100px window drew four columns, so two tile-widths of nothing sat directly
     under the numbers, on the dashboard whose owner's complaint was that it had
     too much empty space.

     THE SHORTCUT ROW HAD THE SAME DEFECT and now shares the same fix rather
     than carrying a second one. It was flex-wrap over fixed 148px buttons, so
     six shortcuts at 1100px wrapped four-and-two with a hand's width of empty
     space beside the last two, reading as a row that had failed to load. That
     is why the two helpers are named `dashColumns`/`dashSpan` and take the
     minimum and gap as arguments: a KPI tile and a shortcut button are
     different sizes, but the rule that picks a column count dividing the item
     count, and widens a short last row to close the gap, is one rule. This
     assertion holds BOTH rows to it, because the next row added to this kit
     should not have to rediscover any of it. */
  const kpi = DK.slice(DK.indexOf('export function KpiTiles'), DK.indexOf('export function DashCard'));
  const shortcuts = DK.slice(DK.indexOf('export function ShortcutGrid'), DK.indexOf('export function DashBody'));
  ok('The KPI row and the shortcut row both pick their column count from their own measured width rather than '
    + 'letting the browser leave a hole, and a short last row spans the leftover columns',
    /function dashColumns\(/.test(DK) && /function dashSpan\(/.test(DK)
      && (/gridColumn: `span \$\{span\}`/.test(DK) || (/grid-column-?'?: [^\n]*`span \$\{span\}`/.test(DK)
        && /grid-column: var\(--lg-dash-kit-/.test(fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'styles', 'screens', 'z-inline.css'), 'utf8'))))
      && !/auto-fit/.test(kpi) && !/auto-fit/.test(shortcuts)
      // Both rows call the shared helpers, and neither has grown a private copy.
      && /dashColumns\(rowW, items\.length/.test(kpi) && /dashColumns\(rowW, items\.length/.test(shortcuts)
      && /ResizeObserver/.test(shortcuts) && !/flexWrap/.test(shortcuts),
    'one measured-column rule, used by the tile row and the shortcut row');

  /* A LABEL WIDER THAN ITS OWN SEGMENT. The split meter clips with
     `overflow: hidden`, and its 56px floor guarantees a one-percent share is
     wide enough to START a word it cannot finish, so a small share read as a
     rendering fault rather than as a small number.
     
     The threshold is asserted as a FLOOR rather than as a value. It began at
     0.16 and that was not enough: measured by db/shot-sweep.mjs, the Assets
     dashboard's "Depreciated" segment is well over a sixth of the bar and still
     cut itself off by 32 pixels, because the string was the name AND the raw
     figure. The figure moved to the legend, which is not width-constrained, and
     is formatted there. Pinning the number would mean this check failing every
     time the threshold is raised, which is the wrong way round. */
  {
    const SM = DK.slice(DK.indexOf('export function SplitMeter'), DK.indexOf('export function RatioMeter'));
    const m = SM.match(/share >= (0\.\d+)/);
    ok('A split-meter segment too narrow for its label drops the label to the legend rather than cropping it mid-word',
      !!m && Number(m[1]) >= 0.16,
      m ? `a segment below ${Math.round(Number(m[1]) * 100)}% of the bar is left as a block of colour` : 'no threshold found');

    /* AND THE SEGMENT PRINTS THE NAME ALONE. Two faults in one string: it did
       not fit, and `2037000` is a dollar amount with no separators, which the
       eye cannot read at a glance whether or not it fits. */
    ok('…and what it prints is the part\'s name, with the figure in the legend where there is room to format it',
      /const text = p\.value > 0 && share >= 0\.\d+ \? p\.label : ''/.test(SM)
        && /fmtInt\(p\.value\)/.test(SM),
      'the segment carries the name, the legend carries the formatted figure');

    /* …including for a screen reader, which gets the accessible name and
       nothing else, so an unformatted figure there is the same defect with
       nobody able to see past it. */
    ok('…and the accessible name on a segment is formatted too, rather than reading out seven bare digits',
      /aria-label=\{`\$\{p\.label\}, \$\{fmtInt\(p\.value\)\}, view these`\}/.test(SM),
      'the segment announces a formatted figure');
  }

  /* REFETCHING DOES NOT BLANK THE SCREEN. `setD(null)` on every range change
     tore the board down to the word "Loading", so the officer comparing two
     months lost the first one the instant they asked for the second, and the
     page jumped by its own height twice. */
  ok('Changing the date range or the filter holds the previous figures, dimmed and inert, instead of tearing the '
    + 'dashboard down to a loading message',
    !/setD\(null\)/.test(srDash) && /setLoading\(true\)/.test(srDash)
      && (/opacity: 0\.5, pointerEvents: 'none'/.test(srDash) || [...fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'styles', 'screens', 'z-inline.css'), 'utf8')
        .matchAll(/\.(lg-service-requests-workspace__[a-z0-9-]+) \{([^}]*)\}/g)].some((m) => /opacity: 0\.5; pointer-events: none/.test(m[2]) && srDash.includes(m[1]))),
    'the previous render is held at reduced opacity');

  /* THE FILTER SCOPES THE WHOLE BOARD, so it does not live inside one card.
     Inside the chart card it read as the chart's own control while silently
     repainting the tiles above it. */
  /* It named StatSearch, which was the control the board used at the time. The
     rebuilt board filters with a search box and four selects instead, so the
     check asks the thing it meant: the controls that re-scope the board are
     ABOVE the tiles in the markup, and not inside a card. The failure it exists
     to catch is the same either way, and it caught it: the rebuild put three of
     the selects inside the volume card, where picking an officer silently
     repaints the five tiles above. */
  /* WHAT THIS ASKS, AND WHY IT NO LONGER SAYS "ABOVE".
     It required the filters to sit above the tiles, and named StatSearch, which
     was the control the board used at the time. Neither is the rule. The rule is
     that a control which repaints the WHOLE board must not read as belonging to
     one card — the failure it exists to catch is three selects sitting in the
     volume card's header, where picking an officer silently changes the five
     tiles above. Above or below the tiles is a layout decision and is the
     council's to make; inside a card is a mistake either way.

     So it asks three things: every filter control is at board level and not
     inside a DashCard, the band says what it scopes, and there is a way to take
     a filter off again. The last one is not decoration: pressing a bar on "by
     category" scopes the board to that category, and the card then holds one
     bar, so without an explicit way back the drill-down is a dead end. */
  /* Build 48 (Changes v12): Division and Team became one select per level of the
     Org Structure, drawn from one template id. */
  const filterIds = ['sr-dash-q', 'sr-dash-officer', 'sr-dash-cat', 'sr-dash-${slot}', 'sr-dash-period'];
  const esc = (x) => x.replace(/[$}{]/g, (c) => '\\' + c);
  const insideACard = filterIds.filter((id) => new RegExp(`<DashCard[^]*?${esc(id)}[^]*?</DashCard>`).test(srDash)
    && !new RegExp(`${esc(id)}[^]*?<DashCard`).test(srDash));
  const present = filterIds.filter((id) => srDash.includes(id));
  ok('Every control that re-scopes the board is at board level rather than inside the one card whose neighbours it '
    + 'would silently repaint, the band says what it scopes, and a filter can be taken off again',
    present.length === filterIds.length
      && insideACard.length === 0
      && !/right=\{<StatSearch/.test(srDash)
      && /Filter the whole dashboard/.test(srDash)
      && /Clear all filters/.test(srDash)
      && /Show all categories/.test(srDash) && /Show the whole Org Structure/.test(srDash),
    `${present.length} filters, none inside a card, with a labelled band and a way back from every drill-down`);

  /* ALL SIX IN ONE PLACE, UNDER THE TILES. Three of them (period, date range,
     team) used to sit up beside the title, which split the controls across two
     parts of the screen and left half of them outside the band that says what
     they scope. Asserted as "the tiles come first, and no filter comes before
     them" rather than by counting lines, so rearranging anything else inside
     the band does not break it. */
  const tilesAt = srDash.indexOf('<KpiTiles');
  const bandAt = srDash.indexOf('Filter the whole dashboard');
  const earliestFilter = Math.min(...filterIds.map((id) => {
    const at = srDash.indexOf(id);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  }));
  ok('All six controls live in the one band under the clickable tiles, so the tiles are the first thing on the '
    + 'board and everything that re-scopes them sits in the band that says so',
    tilesAt > 0 && bandAt > tilesAt && earliestFilter > tilesAt,
    `tiles at ${tilesAt}, band at ${bandAt}, first filter at ${earliestFilter}`);

  /* THE WAY BACK FROM WHAT A TILE OPENS. Every tile, bar, slice and shortcut
     navigates the workspace to another tab, and none of those screens offered a
     route back to the board: the only ones were the left menu and the Home tab
     strip, neither of which says it is where you came from. */
  ok('Every screen a dashboard tile opens offers a named way back to that dashboard, rather than leaving the left '
    + 'menu as the only route',
    /Back to the \{moduleName\} dashboard/.test(SRW) && /setT\('dashboard'\)/.test(SRW),
    'a back control on every non-dashboard tab of the Service Requests workspace');

  /* THE CHART DOES NOT TAKE THE PAGE. `fill` means "grow to the bottom of the
     window", and the only thing in the main column that could grow was the area
     chart, so a six-point trend got roughly 450px of plot on a 1080p screen
     while the rail beside it stopped at its natural height. */
  ok('The Service Requests chart is given a height somebody chose rather than every spare pixel of the viewport, '
    + 'and the kit still offers that choice to the other dashboards',
    /<AreaTrend[\s\S]{0,300}?height=\{\d+\}/.test(srDash) && !/<AreaTrend[\s\S]{0,300}?fill=\{fill\}/.test(srDash)
      && /height\?: number/.test(DK),
    'height on the chart, and no fill threaded into it');
}

/* =============================================================================
 * A CUSTOMER-FACING TAB IS NOT AN OFFICER'S TAB, AND A WAY OUT IS NOT A DEAD END.
 *
 * Two screens, one fault: a control that was built for the officer, left on the
 * surface that is there to show what somebody ELSE sees.
 *
 *   1. THE KNOWLEDGE BASE ARTICLE drew the Records classification & disposal
 *      panel, the records file, the "Filed under" column and the filing actions
 *      on BOTH tabs. The External (customer) tab exists to answer "what does the
 *      customer get", and it was answering it with a retention class, a disposal
 *      authority and a trigger date. The documents, which the customer genuinely
 *      does get and which are the reason somebody opens that tab, were mixed in
 *      with internal-only ones under a records heading.
 *
 *   2. THE WASTE NAVIGATION PLAN offered exactly one way to take the run with
 *      you, and it left the product: a new browser tab on Google Maps, with no
 *      history behind it, so the Back button is dead and nothing said LGERP was
 *      still open in the tab underneath. On the council machine this was found
 *      on, the same machine had already failed to draw the map, so the one way
 *      out of the screen was also the one that could not work.
 *
 * Static, because neither is a server behaviour and neither fails anything: both
 * screens render perfectly. Asserted over code() so a comment describing the fix
 * can never be what passes.
 * ===========================================================================*/
section('A customer-facing tab shows what the customer gets, and a way out says where it goes');
{
  const KB = code(read(path.join(WEB, 'KbWorkspace.tsx')));
  const WASTE = code(read(path.join(WEB, 'WasteWorkspace.tsx')));

  ok('The knowledge base article still has both tabs, so this is about what is ON them',
    /'internal'/.test(KB) && /'external'/.test(KB) && /setTab/.test(KB));

  /* The records file is rendered inside the internal branch. Asserted by
     position rather than by presence: FileDocuments being somewhere in the file
     is exactly what was true before. */
  const tabSplit = KB.indexOf("tab === 'internal' ?");
  ok('The records file is drawn on the INTERNAL tab only, so a retention class is not presented as something the customer is shown',
    tabSplit > 0 && KB.indexOf('FileDocuments register="knowledge_base"') > tabSplit
      && KB.indexOf('FileDocuments register="knowledge_base"') < KB.indexOf('CustomerDocuments', tabSplit),
    tabSplit > 0 ? '' : 'the tab is not branched on at all');
  /* The labelled attachment list — the one that prints every filename with
     "shareable" or "internal" beside it — has to sit INSIDE the internal branch.
     Measured over the branch's own slice rather than over the first occurrence
     in the file: the word appears in the editor above, so a first-occurrence
     test would have been answering a question about a different control. */
  const internalBranch = tabSplit > 0 ? KB.slice(tabSplit, KB.indexOf('<CustomerDocuments', tabSplit)) : '';
  const externalBranch = tabSplit > 0 ? KB.slice(KB.indexOf('<CustomerDocuments', tabSplit)) : '';
  ok('…and so is the attachment list that labels each document internal or shareable, because a filename is the revealing part',
    /shareable/.test(internalBranch) && /isPublic \?/.test(internalBranch)
    && !/isPublic \?[\s\S]{0,200}?internal/.test(externalBranch.slice(0, externalBranch.indexOf('function EmailArticle'))),
    tabSplit > 0 ? '' : 'the tab is not branched on at all');

  ok('The EXTERNAL tab lists the documents the customer can open, which is what somebody opens that tab to check',
    /function CustomerDocuments/.test(KB) && /<CustomerDocuments/.test(KB));
  ok('…chosen by the SAME shareable flag the email attaches, so the preview cannot disagree with what is sent',
    /function CustomerDocuments[\s\S]{0,400}?filter\(\(x[^)]*\)\s*=>\s*x\.isPublic\)/.test(KB));
  ok('…and it names how many are held back, rather than leaving an officer to believe the customer can see all of them',
    /function CustomerDocuments[\s\S]{0,2000}?heldBack/.test(KB)
    && /marked internal, so the customer does not get/.test(read(path.join(WEB, 'KbWorkspace.tsx'))));
  ok('…while NOT naming them, because a filename on a customer-facing preview is the thing that must not appear there',
    !/heldBack[\s\S]{0,600}?\.filename/.test(KB));
  ok('…and it says what the customer receives when nothing is shareable, instead of drawing an empty space',
    /receives the words above and no documents/.test(read(path.join(WEB, 'KbWorkspace.tsx'))));

  /* The run plan. The Google Maps link is deliberately still there — a crew that
     wants turn-by-turn should have it — so this is about what sits beside it. */
  ok('The navigation plan still offers Google Maps, because a crew that wants turn-by-turn should have it',
    /google\.com\/maps\/dir/.test(WASTE));
  ok('…and says in the button that it opens a NEW TAB, so leaving the product is a decision rather than a surprise',
    /Open in Google Maps \(new tab\)/.test(WASTE));
  ok('…and says under the run how to get back, because a fresh tab has nothing behind it and Back does nothing there',
    /separate browser tab/.test(WASTE) && /Back button will not work/.test(WASTE));
  ok('…and that the stops go to Google, which is the sentence a records officer would want to have been given',
    /sends each stop's coordinates to Google|sends each stop.s coordinates to Google/.test(read(path.join(WEB, 'WasteWorkspace.tsx'))));
  ok('…and warns when this machine has just failed to reach a map host, so it does not offer a link that cannot load',
    /mapFailed \? ', and this machine could not reach the map provider/.test(read(path.join(WEB, 'WasteWorkspace.tsx'))));

  ok('THE RUN CAN BE TAKEN WITHOUT LEAVING: there is a printed run sheet, which is what a driver in a truck actually carries',
    /Print run sheet/.test(WASTE) && /openPrintSheet\(`Run sheet/.test(WASTE));
  ok('…with a column for the crew to tick off, and it needs no internet at all',
    /Collected<\/th>/.test(read(path.join(WEB, 'WasteWorkspace.tsx'))));
  ok('…and the run can be copied for a phone, which never leaves the page',
    /Copy the run/.test(WASTE) && /clipboard\.writeText/.test(WASTE));
  ok('…and a blocked print window is said ON THE SCREEN rather than alerted, where a screen reader would never see it',
    /setPrintErr/.test(WASTE) && /\{printErr && <div (style=\{S\.err\}|className="lg-err[^"]*") role="alert">/.test(WASTE));

  /* ONE PRINT WINDOW. Two copies is two answers to "did the pop-up get
     blocked", and the second copy is always the one that forgets to say so. */
  const printers = ['VenueWorkspace.tsx', 'WasteWorkspace.tsx']
    .filter((f) => /window\.open\('',\s*'_blank'/.test(code(read(path.join(WEB, f)))));
  ok('The printable sheet is opened from ONE place, so a blocked pop-up is reported the same way wherever it happens',
    printers.length === 0 && /export function openPrintSheet/.test(code(read(path.join(WEB, 'ui.ts')))),
    printers.length ? `still opening their own: ${printers.join(', ')}` : '');
}

/* =============================================================================
 * A HEAVY SCREEN IS CHUNKED INTO JOBS, AND NOTHING IS LOST DOING IT.
 *
 * Administration had grown screens that were one long vertical scroll. EDRMS
 * Drop Folder measured 2,267 pixels at a 900-pixel viewport — two and a half
 * screens, of which the first screen and a half was prose and summary, so an
 * officer who came to look at the queue read about a thousand words to reach it,
 * every time. After this it is 1,016: one viewport, with every panel still
 * there.
 *
 * BREAKING A SCREEN INTO TABS LOSES THINGS IN THREE SPECIFIC WAYS, and all
 * three are what this section is for rather than the tab strip itself:
 *
 *   1. THE WORDS. The obvious way to quieten a screen is to cut the
 *      explanations, and on this one they are what stops an officer claiming
 *      custody of a document the EDRMS never received, or typing a server path
 *      into a browser. They were moved behind disclosures, not deleted, and the
 *      sentences are named here one by one.
 *   2. THE PROBLEM A HIDDEN PANEL WAS REPORTING. A tab that is not open cannot
 *      warn anybody, so the two numbers that mean the integration has stopped
 *      working ride on the strip as badges.
 *   3. EVERY CONTROL THAT SAID "BELOW". The summary tiles scrolled down to the
 *      queue and filtered it; once the queue was its own tab that click set a
 *      filter on a list nobody could see.
 *
 * Static, over code(), so a comment about the fix can never be what passes.
 * ===========================================================================*/
section('A heavy screen is chunked into jobs, and the words, the warnings and the links all survive it');
{
  const TABS_SRC = read(path.join(WEB, 'ScreenTabs.tsx'));
  const TABS = code(TABS_SRC);
  const EDRMS_SRC = read(path.join(WEB, 'EdrmsDropFolder.tsx'));
  const EDRMS = code(EDRMS_SRC);

  /* ---- The shared strip, and the three things every hand-rolled one got
     wrong. There were eight hand-rolled tab strips in apps/web/src when this
     was written and between them they had none of this. */
  ok('There is ONE tab strip in the kit, so a ninth screen does not get a ninth hand-rolled copy',
    /export function ScreenTabs/.test(TABS));
  ok('…it is a real tablist: the set, the tabs and the panel, not role="tab" on its own',
    /role="tablist"/.test(TABS) && /role="tab"/.test(TABS) && /role="tabpanel"/.test(TABS));
  ok('…the panel is tied to its tab both ways, so moving into it says what it belongs to',
    /aria-controls=/.test(TABS) && /aria-labelledby=/.test(TABS));
  ok('…the arrow keys, Home and End move between tabs, which is what a tab strip is',
    /ArrowRight/.test(TABS) && /ArrowLeft/.test(TABS) && /'Home'/.test(TABS) && /'End'/.test(TABS));
  ok('…and the strip is ONE stop in the tab order, not one per tab, so a keyboard user is not made to press Tab five times to reach the content',
    /tabIndex=\{on \? 0 : -1\}/.test(TABS));
  ok('…the chosen tab survives a save and a come-back, in session storage rather than permanently, because a shared council PC should not open on the last person',
    /sessionStorage/.test(TABS) && !/localStorage/.test(TABS));
  ok('…and storage being blocked still renders the screen, rather than throwing on the way in',
    /catch \{ \/\* storage blocked/.test(TABS_SRC));
  ok('A tab that disappears with a permission falls back instead of drawing an empty panel',
    /keys\.includes\(active\) \? active : keys\[0\]/.test(TABS));

  /* ---- 2. A HIDDEN PANEL CANNOT WARN ANYBODY, so the warnings ride on the strip. */
  ok('A tab can carry a number, so a panel that is not open can still say something is wrong',
    /export function TabBadge/.test(TABS));
  ok('…and the badge is never colour alone: it is a number, and it carries a title that says what it counts',
    /\{v > 999 \? '999\+' : v\}/.test(TABS) && /title=\{title\}/.test(TABS));
  ok('EDRMS: the documents written and never answered for are on the strip, so the integration going quiet is visible from every tab',
    /badge: <TabBadge n=\{staleTotal\} tone="warn"/.test(EDRMS));
  ok('…and so are the documents held by a security marking nobody has mapped, on the tab that maps them',
    /badge: <TabBadge n=\{summary\?\.held\} tone="warn"/.test(EDRMS));

  /* ---- 3. EVERY CONTROL THAT USED TO SAY "BELOW". */
  ok('EDRMS: a summary tile still opens the queue — it switches tab first, rather than filtering a list nobody can see',
    /setTab\('queue'\)/.test(EDRMS) && /scrollIntoView/.test(EDRMS));
  ok('…which needs the strip to be controllable, so this is not a one-screen hack',
    /value\?: string;/.test(TABS) && /onChange\?: \(key: string\) => void;/.test(TABS));
  ok('…and the remembered tab still works when the parent holds the selection',
    /export function rememberedTab/.test(TABS) && /rememberedTab\('edrms-drop'/.test(EDRMS));
  const belows = (EDRMS.match(/\b(below|above)\b/g) || []).length;
  ok('…and nothing in the rendered words still points at a panel that moved to another tab',
    !/Settings, below/.test(EDRMS) && !/work list below/.test(EDRMS)
    && !/"Check first, then write" below/.test(EDRMS),
    `${belows} directional word(s) left in code()`);

  /* ---- 1. THE WORDS. The whole point: quieter, not less honest. ---------- */
  ok('The paragraph that explains WHY is put away rather than deleted, by one shared disclosure',
    /export function Explainer/.test(TABS) && /<Explainer/.test(EDRMS));
  ok('…built on <details>, so the keyboard, the triangle and the announcement come from the browser',
    /<details/.test(TABS));
  ok('…and each one NAMES what is inside it, because "Learn more" makes somebody open it to find out',
    !/summary="(More|Learn more|Read more|Details)"/i.test(EDRMS));
  const KEPT = [
    ['custody passes', 'what happens to a document once the EDRMS answers'],
    ['arbitrary file write on the council', 'why there is no text box for a folder path'],
    ['that proves it left, not', 'why written is not captured'],
    ['not watching the outbox or not writing a return file', 'what to check when documents go unanswered'],
    ['not even a claim on the folder', 'what the dry run does not do'],
    ['twenty years of files', 'what queueing the backlog is for'],
    ['return/processed', 'why a disagreement with the EDRMS can be settled'],
    ['second record', 'why a captured document cannot be re-sent'],
  ];
  const lost = KEPT.filter(([t]) => !EDRMS_SRC.includes(t));
  ok('AND EVERY LOAD-BEARING SENTENCE IS STILL ON THE SCREEN, because a screen that is calm because it stopped telling the truth is worse than a loud one',
    lost.length === 0, lost.length ? `missing: ${lost.map(([, w]) => w).join('; ')}` : `${KEPT.length} checked`);

  /* The read-only explanation is NOT behind a disclosure: it says why the
     controls somebody came for are not on the screen, which is an answer they
     need without having to go looking for it. */
  ok('…while the sentence that explains why a read-only role has no controls stays in plain sight, since it answers a question they did not know to ask',
    /This list is here so you can answer/.test(EDRMS)
    && !/<Explainer[\s\S]{0,400}?This list is here so you can answer/.test(EDRMS));
}

/* =============================================================================
 * A STYLESHEET MAY NOT TURN OFF A SCROLL CONTAINER
 *
 * THE FINDING, and it is the worst class of fault this product has had because
 * nothing about it looks wrong. App.tsx renders a <style> block for focus mode
 * — which is the DEFAULT, `useState(true)` — containing:
 *
 *     .lg-focus > * { min-height: 100vh; overflow: visible !important; }
 *
 * It is there so the full-bleed card is not clipped by its own
 * `overflow: hidden`. But `> *` is every direct child of <main>, and one of
 * those children is the page overlay PageShell renders: a `position: fixed` box
 * pinned to the viewport that does its own scrolling, and that the migration
 * wizard and the field designer live inside.
 *
 * Forcing a fixed box's overflow to `visible` does not spill its content onto
 * the page. A fixed element does not extend the document, so there is nothing
 * extra for the window to scroll, and the box has stopped being a scroll
 * container. Measured in a browser at a 900px viewport on "Set up your
 * council": 1,721px of content in a 900px box, `scrollTop` refusing to leave
 * zero, and fourteen of the thirty-two setup steps rendered and unreachable.
 * Reported from use as "there are items I cannot scroll to".
 *
 * WHY A RATCHET AND NOT JUST A FIX. The fix is a `:not()`. The next person
 * adding a layout override has exactly the same reason to write `> *` and no
 * way of knowing that one of those children must never be touched, because the
 * consequence is invisible in a screenshot: a clipped screen and a long screen
 * look identical.
 *
 * THE RULE. An `!important` overflow declaration whose selector contains a bare
 * `*` must exclude the page overlay by name. A rule that names a class is not
 * caught, and should not be: those are deliberate and their blast radius is
 * readable from the selector.
 * ===========================================================================*/
section('A stylesheet may not turn off a scroll container');
{
  const OVERLAY = 'lg-content-overlay';
  /* Both places the staff app can carry CSS: the <style> blocks React renders,
     and the stylesheet in index.html. */
  const sheets = [
    ...WEB_FILES.map((f) => [rel(f), code(read(f))]),
    /* THROUGH THE SHARED STRIPPER, which index.html was not. Its stylesheet is
       heavily commented, and a comment between two rules was being read as part
       of the next rule's selector, so a comment terminator in the prose made
       `.lg-sidebar` look like a wildcard rule and the check failed on a rule
       that is fine. (Writing that terminator out here closed THIS comment
       early and broke the suite, which is the same joke twice.) */
    ['apps/web/index.html', code(read(path.join(ROOT, 'apps/web/index.html')))],
  ];
  /* A declaration block, its selector, and whether it forces overflow. Written
     against the shapes this app actually uses rather than as a CSS parser:
     `selector { … overflow…: … !important … }` on one line, which is how every
     rule in this product is written. */
  const RULE = /([^{};]+)\{([^{}]*)\}/g;
  const offenders = [];
  let examined = 0;
  let sawFocusRule = false;
  for (const [name, src] of sheets) {
    for (const m of src.matchAll(RULE)) {
      const selector = m[1].trim();
      const body = m[2];
      if (!/overflow[a-z-]*\s*:/.test(body) || !/!important/.test(body)) continue;
      // Only the declaration that is !important counts.
      /* ONLY A VALUE THAT TAKES SCROLLING AWAY. `auto` and `scroll` forced onto
         a wildcard are noisy but harmless — they can only ADD a scroll
         container, never strand content inside one. `visible`, `hidden` and
         `clip` are the three that can, and `visible` is the one that did.
         Narrowing to them is what lets the real exception through: the
         narrow-viewport reflow rule `#lg-main *:has(> table) { overflow-x:
         auto !important }` is a wildcard, is deliberate, and could not strand
         anything if it tried. */
      const forced = body.split(';').some((d) => /overflow[a-z-]*\s*:/.test(d) && /!important/.test(d)
        && /:\s*(visible|hidden|clip)\b/.test(d));
      if (!forced) continue;
      examined++;
      if (/\.lg-focus/.test(selector)) sawFocusRule = true;
      const wildcard = /(^|[\s>+~])\*/.test(selector);
      if (!wildcard) continue;                       // names its target: readable, allowed
      if (selector.includes(`:not(.${OVERLAY})`)) continue;
      offenders.push(`${name}: ${selector} { ${body.trim().slice(0, 90)} }`);
    }
  }

  /* THE SCAN HAS TO BE SEEING SOMETHING. A regex over CSS embedded in
     TypeScript is exactly the kind of pattern that stops matching and takes its
     assertion green with it, so the number of forced-overflow rules it found at
     all is asserted before the offenders are. */
  /* THE CONTROL NAMES THE RULE IT MUST SEE. "At least N" was the first version
     and it broke the moment the pattern was narrowed from "any forced
     overflow" to "forced to a value that removes scrolling" — which is the
     right narrowing, and a count is the wrong way to prove a scan is alive.
     The focus-mode rule in App.tsx is the one this whole section exists for, it
     is embedded in TypeScript rather than in a stylesheet, and if the scan
     cannot see THAT one it can see nothing that matters. */
  ok('…and the scan can still see the focus-mode override inside App.tsx, which is the rule this section exists for and the hardest one to parse',
    sawFocusRule,
    `${examined} rule(s) force overflow to visible/hidden/clip across ${sheets.length} source(s); .lg-focus ${sawFocusRule ? 'seen' : 'NOT SEEN'}`);

  ok('No stylesheet forces overflow on a wildcard selector without excluding the page overlay, which is a fixed box that does its own scrolling',
    offenders.length === 0,
    offenders.length
      ? `${offenders.join(' | ')} — a \`> *\` override reaches the page overlay PageShell renders, and forcing a fixed box's overflow to visible does not spill its content, it strands it. Add :not(.${OVERLAY}) to the selector.`
      : 'the focus-mode override excludes it by name');

  /* AND THE PATTERN STILL RECOGNISES THE SHAPE IT EXISTS TO CATCH, written out
     here rather than found in the app, for the reason the five ratchets above
     each carry one: a count that falls to zero because the regex stopped
     matching reads exactly like a fix. */
  const SPECIMEN = '.lg-focus > * { min-height: 100vh; overflow: visible !important; }';
  let caught = false;
  for (const m of SPECIMEN.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (/overflow[a-z-]*\s*:/.test(m[2]) && /!important/.test(m[2])
      && /(^|[\s>+~])\*/.test(sel) && !sel.includes(`:not(.${OVERLAY})`)) caught = true;
  }
  ok('…and it still recognises the exact rule that stranded fourteen setup steps, so the check above is about the app rather than about a pattern that has stopped matching',
    caught, 'the specimen is matched');

  /* THE OVERLAY ALSO HAS TO STILL BE ASKING TO SCROLL. The exclusion protects
     an inline `overflow-y: auto` that something else could quietly delete. */
  const CHROME = code(read(path.join(WEB, 'ScreenChrome.tsx')));
  ok('…and the page overlay still declares its own scrolling, which is the thing the exclusion exists to protect',
    // Inline, or since styling S5 in the screen class the overlay carries.
    (/overflowY:\s*'auto'/.test(CHROME) || (() => { const m = CHROME.match(/className="lg-content-overlay ([^"]*)"/); if (!m) return false;
      const css = fs.readdirSync(path.join(WEB, 'styles/screens')).map((f) => read(path.join(WEB, 'styles/screens', f))).join('\n');
      return m[1].split(/\s+/).some((c) => new RegExp(`\\.${c}\\s*\\{[^}]*overflow-y:\\s*auto`).test(css)); })())
      && /className="lg-content-overlay[ "]/.test(CHROME),
    'PageShell sets overflowY on the overlay it names');
}

/* =============================================================================
 * THE DOCUMENTS BLOCK SAYS EACH THING ONCE
 *
 * It is drawn on thirteen record screens and the person who meets it most often
 * is not a records officer. It opened with a records-classification heading, a
 * warning that the record was not mapped, the SAME warning again in grey
 * underneath (the component hard-coded one sentence and the server's
 * `sourceLabel` composed a near-identical one), where to go and fix it, the
 * record type, a second heading, a third empty state, and only then the upload
 * control somebody had come for. Reported as "quite confusing for an end user".
 * ===========================================================================*/
section('The documents block says each thing once');
{
  const FD = code(read(path.join(WEB, 'FileDocuments.tsx')));
  const RS = code(read(path.join(WEB, 'RecordSentence.tsx')));
  const HEADLINE = 'RecordClassificationHeadline';

  ok('The documents block still reads, so the checks below are about it',
    FD.length > 2000 && FD.includes(HEADLINE), `${FD.length} characters`);

  /* THE ORDER IS THE FIX. Upload before classification, in the source as on the
     screen. */
  const upload = FD.indexOf('<Attachments');
  /* WHERE IT IS DRAWN, not where it is imported or assigned. The component name
     appears in the import at the top and in the `records` const above the
     return, so `lastIndexOf` on the name answered a different question. */
  const classify = FD.indexOf('{records}');
  ok('An officer meets the upload control before the records classification, rather than after five paragraphs of it',
    upload > 0 && classify > upload,
    upload > 0 && classify > upload ? 'classification is drawn below the file' : `<Attachments> at ${upload}, {records} at ${classify}`);

  ok('…and the classification detail is put away behind a disclosure that names what is inside it, rather than deleted',
    /<Explainer\s+summary="How/.test(FD), 'Explainer, with a summary that says what it holds');

  /* THE DUPLICATED SENTENCE. The server composes the long form; the component
     must not compose a second one. */
  const SERVER = read(path.join(ROOT, 'apps/api/src/disposal/record-headline.ts'));
  const serverSays = /counted as unsentenced rather than filed under something nobody chose/.test(SERVER);
  const uiSays = /counted as unsentenced rather than filed under something nobody chose/.test(RS);
  ok('The "unsentenced rather than filed under something nobody chose" sentence is composed in one place, not two',
    serverSays && !uiSays,
    serverSays ? (uiSays ? 'the component writes its own copy of the server sentence again' : 'server only') : 'the server no longer composes it — has it moved?');

  /* THREE EMPTY STATES BECAME ONE. */
  ok('An empty file is announced once, rather than by a summary, an empty grid and a row inside it',
    /const empty = t\.documents === 0/.test(FD) && /\{!empty && \(/.test(FD)
    && !/No documents on this file yet/.test(FD),
    'the register is not drawn at all when nothing is filed');

  /* AND THE BLOCK DOES NOT CARRY TWO HEADINGS FOR ONE THING. */
  ok('A caller that has already drawn a heading can say so, so the block does not nest a second one inside the first',
    /title\?: string \| null/.test(FD) && /\{title && <div (style=\{headStyle\}|className="[^"]*head-style[^"]*")>/.test(FD),
    'title={null} suppresses the inner heading');
  const PERMITS = code(read(path.join(WEB, 'PermitsWorkspace.tsx')));
  ok('…and the permit screen, which wrapped it in a Section called Documents and then passed a second title, uses it',
    /<FileDocuments[^>]*title=\{null\}/.test(PERMITS), 'Permits & Approvals draws one heading');
}

/* ===========================================================================
 * ONE PRODUCT: SECONDARY BODY TEXT IS ONE GREY
 *
 * Measured. db/shot-sweep.mjs and db/shot-resident-sweep.mjs both now count the
 * PROSE on every screen they visit, and looking at where the staff app's prose
 * is drawn turned up four greys doing one job: #374151 (140 uses, 10.3:1 on
 * white), #3f4552 (17, 9.6:1), #4b5563 (14, 7.6:1) and #6b7280 (5, 4.8:1).
 *
 * All four pass AA, so this was never an accessibility defect — it is the
 * "same look and feel" question, and three of these are visibly different
 * weights of the same sentence depending on which screen you are on. The 31
 * minority uses in a text role were converted to the dominant one.
 *
 * #6b7280 IS DELIBERATE AND IS LEFT ALONE. It is MigrationWizard's STEP_TODO,
 * which has its own contrast note beside it saying what it is and why it is a
 * step lighter, and it is the stroke colour of the process diagram's arrows. A
 * ratchet that cannot tell a considered exception from an accident is a ratchet
 * somebody turns off, so it is named here rather than swept up.
 *
 * NORMALISED BY VALUE, NOT BY TOKEN, and that is a deliberate limit. The staff
 * app has no token module: every one of these is an inline style and the
 * constants that do exist are per-file (AMBER_INK in two files, MUT in one).
 * Introducing one and converting six hundred call sites is not a change to make
 * in the same delivery as a sweep. This holds the line at four greys becoming
 * one; it does not pretend the staff app has a design-token layer.
 * ======================================================================== */
{
  const GREYS = ["#3f4552", "#4b5563", "#555", "#444", "#333"];
  const offenders = [];
  for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) {
    const src = code(read(path.join(WEB, f)));
    for (const g in GREYS) {
      const grey = GREYS[g];
      /* Only in a TEXT role. The same value as a diagram's `ink`, `fill` or
         `stroke` is a palette entry for a shape, not a sentence, and
         ProcessDiagram.tsx legitimately has one. */
      const re = new RegExp("color: ['\"]" + grey + "['\"]", 'g');
      const n = (src.match(re) || []).length;
      if (n) offenders.push(`${f}: ${n}× ${grey}`);
    }
  }
  ok('Secondary body text in the staff app is one grey, not seven',
    offenders.length === 0,
    offenders.length
      ? `${offenders.join('; ')}. Use #374151 — it is the dominant value and no lighter than any of these. See the note above for why #6b7280 is exempt.`
      : 'the 125 minority uses were converted to #374151');

  /* The recognition control. A scan for two string literals that have all been
     removed matches nothing whether or not it works, so it is proved against
     the value that is SUPPOSED to be there. */
  let dominant = 0;
  for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) {
    dominant += (code(read(path.join(WEB, f))).match(/color: '#374151'/g) || []).length;
  }
  /* Since styling S3 that ink is the token --lg-blue-750 (#374151), used from
     the screens and their stylesheets, and no screen may type a hex at all. */
  if (/--lg-blue-750:\s*#374151/.test(read(path.join(WEB, 'styles/tokens.css')))) {
    const css = [path.join(WEB, 'styles'), path.join(WEB, 'styles/screens')].flatMap((d) => fs.readdirSync(d).filter((n) => n.endsWith('.css')).map((n) => read(path.join(d, n)))).join('\n');
    for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) dominant += (code(read(path.join(WEB, f))).match(/var\(--lg-blue-750\)/g) || []).length;
    dominant += (css.match(/var\(--lg-blue-750\)/g) || []).length;
  }
  ok('…and the scan that proved it can see a colour in a style at all',
    dominant >= 100, `${dominant} use(s) of the one secondary ink found`);
}

/* ===========================================================================
 * A REGISTER EXPLAINS ITSELF ONCE, AND ON ITS FIRST DAY THE EMPTY STATE WINS
 *
 * Found by the same pass. A register tab that opens with a description AND
 * hands DataGrid an `empty=` sentence shows both on a council's first day: one
 * above the other, in two weights, saying the same thing. That is the exact
 * fault taken out of the documents block, and the only difference between the
 * two sentences was that the empty state's version points at the next step.
 *
 * Two of these existed, both in FeesWorkspace.tsx (fee modules and fee
 * categories). The floor is zero: the description is now conditional on the
 * register having rows, so on the day it is empty the empty state is the one
 * that survives.
 * ======================================================================== */
{
  const pairs = [];
  for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) {
    const src = code(read(path.join(WEB, f)));
    // Inline, or since styling S5 as the lg-fs-md class.
    const re = /<p (?:style=\{\{ fontSize: 13[^}]*\}\}|className="lg-fs-md[^"]*")>([^<]{60,})<\/p>/g;
    let m;
    while ((m = re.exec(src))) {
      /* Already conditional on the register having rows, which is the fix. The
         look-behind is written as a slice because the preceding guard is what
         distinguishes a fault from its remedy, and both contain the same <p>. */
      const before = src.slice(Math.max(0, m.index - 40), m.index);
      if (/(rows|items)\.length > 0 && $/.test(before)) continue;
      const tail = src.slice(m.index + m[0].length, m.index + m[0].length + 900);
      if (!/empty=\{?(emptyState\(|<>)/.test(tail)) continue;
      pairs.push(`${f}: "${m[1].slice(0, 54)}…"`);
    }
  }
  ok('No register explains itself twice over on the day it is empty',
    pairs.length === 0,
    pairs.length
      ? `${pairs.join('; ')} sits above a DataGrid that also hands an empty state the same explanation. Wrap the description in rows.length > 0, or drop one of them.`
      : 'an unconditional description above an empty state: none');

  /* The recognition control, which this section needs more than most: it scans
     for a pattern that has been REMOVED, so a broken scan and a clean product
     look identical. Proved against the half of the pattern that is still
     there — the conditional form the two call sites were converted to. */
  const FEES = code(read(path.join(WEB, 'FeesWorkspace.tsx')));
  ok('…and the scan can see the shape it is looking for, in the conditional form the two call sites now use',
    (FEES.match(/rows\.length > 0 && <p (style=\{\{ fontSize: 13|className="lg-fs-md)/g) || []).length === 2,
    'both fee register descriptions are conditional on the register having rows');
}

/* ===========================================================================
 * A DELIBERATE ELLIPSIS SAYS WHAT IT HID
 *
 * The previous build drew this distinction and fixed one call site with it: a
 * silent cut is a defect, a deliberate ellipsis is a decision, and the useful
 * question about a decision is whether the full text is reachable any other
 * way. The consultation register was the one call site looked at.
 *
 * Measured across the whole staff app this time: 38 call sites truncate text on
 * purpose, and 33 of them had no `title`. So a cost centre called "CP2019 ·
 * Armidale Regional s7.11 Contributions Plan", a review for an "Accounts
 * Payable Officer · FY26 Mid-year check-in", an attachment's filename and a
 * drawer's own heading all ended in three dots with no way at all to read the
 * rest, short of opening the record to find out whether it was the one you
 * wanted. All 33 now carry the text they truncate.
 *
 * TWO ARE EXEMPT BY NAME, because a budget that hides its exceptions is a
 * budget nobody can audit:
 *
 *   EnvironmentChip.tsx  the ellipsis is inside chipStyle(), a style FUNCTION,
 *                        and the title is on the element that calls it. The
 *                        scan reads one line and cannot see forty lines away.
 *   ScreenChrome.tsx     the breadcrumb branch that truncates is the one where
 *                        `breadcrumb` is a ReactNode rather than a string, and
 *                        a ReactNode has no string form to put in a title. The
 *                        string branch renders <Breadcrumb> and does not
 *                        truncate at all.
 * ======================================================================== */
{
  /* Since styling S5 most truncation is a class: any class whose rule sets
     text-overflow: ellipsis counts as a truncating call site. */
  const ellipsisClasses = [path.join(WEB, 'styles'), path.join(WEB, 'styles/screens')]
    .flatMap((d) => fs.readdirSync(d).filter((n) => n.endsWith('.css')).map((n) => read(path.join(d, n))))
    .flatMap((css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*text-overflow:\s*ellipsis[^{}]*)\}/g)])
    .flatMap((m) => [...m[1].matchAll(/\.(lg-[\w-]+)/g)].map((x) => x[1]));
  const ELLIPSIS_CLASS = ellipsisClasses.length ? new RegExp(`className=[^>]*\\b(${[...new Set(ellipsisClasses)].join('|')})\\b`) : /$^/;
  const EXEMPT = new Set(['EnvironmentChip.tsx', 'ScreenChrome.tsx']);
  const untitled = [];
  let sites = 0;
  for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) {
    /* codeKeepingLines so the line numbers in a failure point at the real line,
       and so a `title` mentioned in a comment above cannot satisfy the check. */
    const lines = codeKeepingLines(read(path.join(WEB, f))).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes("textOverflow: 'ellipsis'") && !ELLIPSIS_CLASS.test(lines[i])) continue;
      sites++;
      if (EXEMPT.has(f)) continue;
      /* The attribute may be a few lines above the style, on a multi-line tag.
         An aria-label counts: it is the same promise made to a screen reader. */
      const window = lines.slice(Math.max(0, i - 3), i + 2).join('\n');
      if (!/title=|aria-label=/.test(window)) untitled.push(`${f}:${i + 1}`);
    }
  }
  ok('Every deliberate ellipsis in the staff app says what it hid',
    untitled.length === 0,
    untitled.length
      ? `${untitled.length} of ${sites} truncate text with no title and no aria-label: ${untitled.slice(0, 12).join(', ')}${untitled.length > 12 ? ', and more' : ''}. Add title={<the same text>}, or widen the box.`
      : `${sites} truncating call site(s), 2 exempt by name above`);

  /* The recognition control. This scan's subject has been removed from the
     product, so it would report a clean app whether or not it works. It is
     proved against the thing that IS still there: the call sites themselves. */
  ok('…and the scan can still find a truncating style at all',
    sites >= 30, `${sites} call site(s) that truncate on purpose`);
}

/* ===========================================================================
 * THE BROWSER WALK STILL REACHES THE WHOLE PRODUCT
 *
 * Three properties of db/shot-sweep.mjs, each of which it lost once and each
 * loss of which looked like good news in the output:
 *
 *   1. IT RELOADS WHEN A CLICK FAILS. A run reached 166 of 252 destinations and
 *      then printed "click failed" for all 86 remaining entries in a row. A
 *      record screen had left something covering the menu, Home was underneath
 *      it, and the walk printed 166 clean screens and exited zero.
 *   2. IT SAYS HOW FAR IT GOT, and exits non-zero when it could not reach the
 *      product. Without that, a sweep of two thirds of the app is formatted
 *      exactly like a sweep of all of it.
 *   3. IT OPENS EVERY TAB ON A RECORD. It used to click the Documents tab if
 *      there was one and measure that, so a record with fourteen panels
 *      contributed one number.
 *
 * Asserted here rather than in the harness, because a harness cannot check that
 * it has not been simplified.
 * ======================================================================== */
{
  const SWEEP = path.join(ROOT, 'db/shot-sweep.mjs');
  const sw = fs.existsSync(SWEEP) ? read(SWEEP) : '';
  ok('The staff browser walk reloads the app when a click fails, rather than treating a stuck overlay as a verdict about the entry',
    /failed again after reloading the app/.test(sw) && /page\.goto\(`http:\/\/127\.0\.0\.1:\$\{WEB_PORT\}\/`/.test(sw),
    sw ? 'a failed click reloads and retries once' : 'db/shot-sweep.mjs is gone');
  ok('…and it reports its reach and fails when it could not get to the product, so two thirds of a sweep cannot read like all of it',
    /reach: \$\{rows\.length\} measured of/.test(sw) && /unreachable\.length \? 1 : 0/.test(sw),
    'reach is printed and a short walk exits non-zero');
  ok('…and the record drill opens every tab on a record, not just the first or the one called Documents',
    /getByRole\('tab'\)/.test(sw) && /TAB_CAP/.test(sw) && /cappedRecords\.push/.test(sw),
    'every tab up to a cap, and the cap is reported when it bites');

  /* The recognition control. Three regular expressions over one file match
     nothing at all if the path is wrong, and three failures would then read as
     three real regressions. Proved against the file being the right file. */
  ok('…and the scan is reading the sweep rather than an empty string',
    sw.length > 8000 && /const PROBE/.test(sw), `${sw.length} bytes, with the measurement probe in it`);
}

/* ========================================================================
 * THE THREE CONSISTENCY RATCHETS
 *
 * All three exist because a council looked at the product and said the screens
 * do not feel like one system. Each one was measured before it was fixed, and
 * each number below is the measurement, held so it can fall and cannot quietly
 * grow back.
 * ====================================================================== */
{
  const files = fs.readdirSync(WEB).filter((f) => f.endsWith('.tsx'));
  const src = new Map(files.map((f) => [f, read(path.join(WEB, f))]));

  /* ---- 1. A TILE THAT OPENS SOMETHING LOOKS LIKE IT DOES ---------------
     The tiles were clickable from the day the kit was written and a clickable
     one was drawn EXACTLY like a dead one until the pointer was over it. The
     affordance therefore existed only for somebody who had already guessed it
     was there. A screenshot could not tell the two kinds apart, which is how
     it survived four modules. */
  const KIT = src.get('DashKit.tsx') || '';
  ok('A dashboard tile that opens something carries a chevron AT REST, not only under the pointer',
    /t\.onClick && \(/.test(KIT) && /data-tile-chevron/.test(KIT),
    'the chevron is drawn from t.onClick, so it cannot appear on a tile that goes nowhere');
  ok('…and it is drawn only on a tile that really does open something, so the affordance stays honest',
    KIT.indexOf('data-tile-chevron') > KIT.indexOf('{t.onClick && ('),
    'inside the onClick guard');
  ok('…and the kit writes down WHEN a tile should have a destination and when it should not',
    /A tile that COUNTS A LIST must open that list/.test(KIT)
    && /DESCRIBES THE RECORD ON SCREEN is a fact, not a destination/.test(KIT));

  /* ---- 2. THE NUMBER OF TILES THAT GO NOWHERE ---------------------------
     32 of 154 when this was first measured, and a third of those are honest:
     the step count of the process map you are already looking at opens nothing,
     and neither does a sum of money. The budget is the measurement, not a
     target of zero, because forcing a destination onto a tile that has none
     would mean inventing a filter the register does not have. */
  const TILE_BUDGET = 26;
  let tiles = 0; const nowhere = [];
  for (const [f, text] of src) {
    if (!text.includes('KpiTile')) continue;
    const spans = [];
    const push = (re, open) => {
      for (const m of text.matchAll(re)) {
        let k = m.index + m[0].length - 1, depth = 0;
        while (k < text.length) {
          if (text[k] === open) depth++;
          else if (text[k] === ']') { depth--; if (!depth) break; }
          k++;
        }
        spans.push([m.index + m[0].length, k]);
      }
    };
    push(/<KpiTiles\s+items=\{\[/g, '[');
    push(/:\s*KpiTile\[\]\s*=\s*(?:\w+\s*\?\s*)?\[/g, '[');
    for (const [a, b] of spans) {
      let depth = 0, cur = '';
      for (const ch of text.slice(a, b)) {
        if (ch === '{') depth++;
        if (depth > 0) cur += ch;
        if (ch === '}') {
          depth--;
          if (!depth && cur) {
            if (cur.includes('label:') && cur.includes('value:')) {
              tiles++;
              if (!cur.includes('onClick')) {
                const lab = /label: '([^']*)'/.exec(cur);
                nowhere.push(`${f}:${lab ? lab[1] : '?'}`);
              }
            }
            cur = '';
          }
        }
      }
    }
  }
  ok(`The scan can see the dashboard tiles at all (${tiles} found across the app)`,
    tiles > 120, `${tiles} tiles`);
  ok(`The number of tiles that open nothing has not grown (${nowhere.length} of ${tiles}, budget ${TILE_BUDGET})`,
    nowhere.length <= TILE_BUDGET,
    nowhere.length > TILE_BUDGET
      ? `${nowhere.length} tiles go nowhere. A tile that counts a list must open it: ${nowhere.slice(0, 6).join(', ')}`
      : `${nowhere.length} are facts about the record on screen rather than destinations`);

  /* ---- 3. A SCREEN'S LEAD IS ONE SENTENCE ------------------------------
     101 screens opened with more than two hundred characters of prose. Panel
     now keeps the first sentence and puts the rest behind a disclosure, which
     fixes every one of them at once and cannot drift, because no screen has to
     remember to do it. */
  const RF = src.get('RatesFunctions.tsx') || '';
  ok('A screen lead longer than the threshold keeps its first sentence and puts the rest away',
    /export function splitLead/.test(RF) && /LEAD_MAX/.test(RF) && /<Explainer summary=\{detailSummary/.test(RF),
    'Panel splits the blurb rather than every screen remembering to');
  ok('…and nothing is deleted or truncated: the whole text is still in the page either way',
    !/slice\(0, LEAD_MAX\)/.test(RF) && /return \{ lead: text, rest: '' \}/.test(RF));
  ok('…and a first sentence that is itself long is left alone, rather than the opening line being hidden',
    /if \(!rest \|\| lead\.length > LEAD_MAX\) return \{ lead: text, rest: '' \}/.test(RF));
  ok('…and the disclosure never says "More", "Details" or "Read more", which name nothing',
    !/summary=\{?"?(More|Details|Read more|Learn more)"/.test(RF),
    'the automatic label names the screen');

  /* ---- 4. THE MEASUREMENT CAN SEE THE DIFFERENCE -----------------------
     It could not. The sweep counted text inside a closed disclosure exactly as
     it counted a wall of prose at the top, so a screen that had just been fixed
     measured the same as before. A measurement that cannot distinguish its
     subjects is not a measurement. */
  const SWEEP2 = read(path.join(ROOT, 'db/shot-sweep.mjs'));
  ok('The prose measure can tell a wall of text from the same words put away behind a disclosure',
    /putAwayIn/.test(SWEEP2) && /DETAILS' && !n\.hasAttribute\('open'\)/.test(SWEEP2),
    'text under a closed disclosure is counted separately as "put away"');
  ok('…and it still REPORTS what was put away, so prose cannot be hidden from the measure by hiding it from the officer',
    /put away/.test(SWEEP2) && /out\.putAway = putAway/.test(SWEEP2));
}

/* ---------------------------------------------------------------------------
 * WF-H5: the workforce screens (ACCESSIBILITY.md §1.7). Each guard is a defect
 * that was found on 1 November 2026 and fixed, so it does not come back.
 * ------------------------------------------------------------------------- */
{
  const html = read(path.join(ROOT, 'apps/web/index.html'));
  ok('A date or time box keeps its focus ring while focus is on its own calendar or clock button',
    /input:is\(\[type="date"\], \[type="time"\][^)]*\):focus-within\s*\{[^}]*outline:\s*3px/.test(html));
  const sources = ['SelfServiceWorkspace.tsx', 'TimeWorkspace.tsx', 'RosterWorkspace.tsx', 'HrFormsWorkspace.tsx'];
  const loose = [];
  for (const f of sources) {
    const src = read(path.join(WEB, f));
    /* A label beside a control and not tied to it: the pattern every one of the defects took. */
    const re = /<label style=\{[^}]*\}+>([^<{]+)<\/label>\s*<(input|select|textarea)(?![^>]*\b(aria-label|aria-labelledby|id)=)/g;
    let m; while ((m = re.exec(src))) loose.push(`${f}: "${m[1].trim()}"`);
    /* A control in a timesheet or form row with no name at all. */
    for (const line of src.split('\n')) {
      if (/<(input|select|textarea)\b/.test(line) && !/aria-label|aria-labelledby|\bid=|type="(checkbox|radio|hidden|file)"|display: 'none'|<label/.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line)) loose.push(`${f}: ${line.trim().slice(0, 90)}`);
    }
  }
  ok('Every form control on the timesheet, roster, self-service and HR form screens has an accessible name', loose.length === 0, loose.slice(0, 6).join(' | '));
  ok('A goal\'s progress slider is saved from the keyboard, not only on mouse release',
    /type="range"[\s\S]{0,600}onKeyUp=/.test(read(path.join(WEB, 'SelfServiceWorkspace.tsx'))));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('  ✅  The menu tells the truth about what it opens.');
