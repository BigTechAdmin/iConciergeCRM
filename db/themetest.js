/* =============================================================================
 * LGERP: the council theme (Styling Migration R1, R2, R5, R6).
 *
 * One versioned document styles both apps. This proves: the server's allowlist
 * is the apps' own tokens; a change is held through draft, in test, approved
 * (by somebody else, with every visual difference accepted) and published;
 * nothing reaches either app before it is published; readability failures are
 * refused; the resident app is only sent a theme it can read; a preview link
 * shows an in-test version; any earlier version restores in one step; and the
 * staff and resident apps read the published values. Also the static guards:
 * no hard-coded colour outside the token files in either app.
 *
 * Builds and drops its own throwaway database.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const gen = require('./gen-theme-tokens');

const TEST_DB = 'lgerp_themetest';
const PORT = 4361;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 220);

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  section('0. The allowlist is the apps\' own tokens (static)');
  ok('apps/api/src/theme/staff-tokens.generated.ts matches apps/web/src/styles/tokens.css (run node db/gen-theme-tokens.js after changing it)',
    read('apps/api/src/theme/staff-tokens.generated.ts') === gen.generate());
  ok('apps/api/src/theme/resident-tokens.generated.ts matches apps/mobile/src/theme.defaults.json',
    read('apps/api/src/theme/resident-tokens.generated.ts') === gen.generateResident());
  const themeTs = read('apps/mobile/src/theme.ts');
  ok('The resident theme starts from theme.defaults.json, the one place its defaults are written', /import DEFAULTS from '\.\/theme\.defaults\.json'/.test(themeTs));
  ok('…and every module-scope StyleSheet in the resident app became a theme-aware factory',
    (() => { let n = 0; const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && f !== 'theme.ts' && /^const \w+ = StyleSheet\.create\(/m.test(fs.readFileSync(p, 'utf8'))) n++; } }; walk(path.join(ROOT, 'apps/mobile/src')); return n === 0; })());
  const HEX = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/;
  const hexOutside = (dir, allowed) => {
    const out = [];
    const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { walk(p); continue; } if (!/\.tsx?$/.test(f) || allowed.includes(f)) continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => { const s = line.trim(); if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*')) return; if (/type=["']color["']|brandHex\(|'--lg-brand/.test(line)) return; if (HEX.test(line.replace(/&#\d+;|https?:\/\/\S+/g, ''))) out.push(`${path.relative(ROOT, p)}:${i + 1}`); }); } };
    walk(path.join(ROOT, dir)); return out;
  };
  const guard = require('./style-guard').scan(); const staffHex = guard.staff.hex;
  ok('No hard-coded colour in the staff app outside the token files and the brand code', staffHex.length === 0, staffHex.slice(0, 8).join(' '));
  const resHex = guard.resident.hex;
  ok('No hard-coded colour in the resident app outside theme.defaults.json and the brand code', resHex.length === 0, resHex.slice(0, 8).join(' '));

  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('\nBuilding a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const val = async (q, p = []) => { const r = (await tdb.query(q, p)).rows[0]; return r ? Object.values(r)[0] : null; };
    const gloria = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
    ok('The administrator signs in', !!gloria);
    const role = (await api('POST', '/api/roles', { name: 'Theme approver', permissions: ['admin.config'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'th_second', password: 'copper-kettle-marigold-4', displayName: 'Second Person', roleId: role, mustChangePassword: false }, gloria);
    const second = (await api('POST', '/api/auth/login', { username: 'th_second', password: 'copper-kettle-marigold-4' })).body?.token;
    ok('A second administrator signs in', !!second);
    const plain = (await api('POST', '/api/roles', { name: 'Theme none', permissions: ['customers.view'] }, gloria)).body?.id;
    await api('POST', '/api/users', { username: 'th_plain', password: 'copper-kettle-marigold-4', displayName: 'Plain Officer', roleId: plain, mustChangePassword: false }, gloria);
    const plainTok = (await api('POST', '/api/auth/login', { username: 'th_plain', password: 'copper-kettle-marigold-4' })).body?.token;

    section('1. Nothing published: both apps use their shipped defaults');
    let r = await api('GET', '/api/theme');
    ok('The staff app is told version 0 with no changes, without signing in (the sign-in screen is styled too)', r.status === 200 && r.body?.version === 0 && Object.keys(r.body?.staff || {}).length === 0, JSON.stringify(r.body));
    r = await api('GET', '/api/portal/theme', null, null, { 'X-App-Version': '0.1.0', 'X-Theme-Schema': '1' });
    ok('…and so is the resident app', r.status === 200 && r.body?.version === 0 && Object.keys(r.body?.resident || {}).length === 0);
    r = await api('GET', '/api/theme/admin/schema', null, gloria);
    ok('The editor is given plain-language rows, each setting both apps', r.body?.concepts?.length >= 15 && r.body.concepts.some((c) => c.label === 'Text' && c.staff.includes('--lg-ink') && c.resident.includes('colors.text')));
    r = await api('GET', '/api/theme/admin/schema', null, plainTok);
    ok('An officer without admin.config cannot open the editor', r.status === 403, String(r.status));

    section('2. A draft is held, and checked');
    r = await api('POST', '/api/theme/admin/versions', { reason: 'Larger body text' }, gloria);
    const v1 = r.body?.id;
    ok('A draft is started', r.status < 300 && r.body?.stage === 'draft', msgOf(r));
    r = await api('PATCH', `/api/theme/admin/versions/${v1}`, { tokens: { staff: { '--lg-ink': '#ffffff' }, resident: {} } }, gloria);
    ok('Saving a draft with white text on white cards is allowed (it is only a draft)…', r.status < 300);
    ok('…and the check says why it cannot go further', r.body?.validation?.ok === false && r.body.validation.errors.some((e) => /Text on a card/.test(e)));
    r = await api('POST', `/api/theme/admin/versions/${v1}/submit`, {}, gloria);
    ok('A theme that fails WCAG 2.1 AA is refused for test, saying which pair failed', r.status === 400 && /Text on a card/.test(msgOf(r)), msgOf(r));
    r = await api('PATCH', `/api/theme/admin/versions/${v1}`, { tokens: { staff: { '--lg-left-pad': '4px', '--lg-fs-md': '2px' }, resident: { 'colors.nope': '#111111', 'type.body': 99 } } }, gloria);
    const errs = r.body?.validation?.errors || [];
    ok('A setting that is not on the allowlist is refused by name', errs.some((e) => /--lg-left-pad is not a setting/.test(e)) && errs.some((e) => /colors\.nope is not a setting/.test(e)), errs.join(' | ').slice(0, 300));
    ok('…and a size out of range is refused', errs.some((e) => /--lg-fs-md must be from 10 to 32/.test(e)) && errs.some((e) => /type\.body/.test(e)));
    r = await api('PATCH', `/api/theme/admin/versions/${v1}`, { tokens: { staff: { '--lg-fs-md': '14px', '--lg-ink': '#1f2430', '--lg-page': '#f0f2f4' }, resident: { 'type.body': 16, 'colors.text': '#1f2430', 'colors.accent': '#b38a14' } } }, gloria);
    ok('A readable change saves, with values equal to the defaults dropped so only real changes are kept', r.status < 300 && r.body?.validation?.ok === true && !('--lg-ink' in r.body.tokens.staff) && r.body.tokens.staff['--lg-fs-md'] === '14px' && !('colors.text' in r.body.tokens.resident), JSON.stringify(r.body?.tokens));
    r = await api('GET', '/api/theme');
    ok('Nothing has reached the staff app', Object.keys(r.body?.staff || {}).length === 0);

    section('3. In test, approved by somebody else, published');
    r = await api('POST', `/api/theme/admin/versions/${v1}/submit`, {}, gloria);
    ok('It goes to test', r.status < 300 && r.body?.stage === 'in_test', msgOf(r));
    r = await api('GET', '/api/theme');
    ok('A version in test is NOT live in production', Object.keys(r.body?.staff || {}).length === 0);
    r = await api('POST', `/api/theme/admin/versions/${v1}/approve`, {}, second);
    ok('It cannot be approved before the visual regression suite has run on it', r.status === 400 && /regression suite/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v1}/regression`, { baseline: 'shipped defaults', screens: [
      { app: 'staff', name: 'A register', changedPixels: 1200, changedPercent: 0.4 },
      { app: 'resident', name: 'Home', changedPixels: 0, changedPercent: 0 },
    ] }, gloria);
    ok('The regression report is attached', r.status < 300 && r.body?.regression?.screens?.length === 2, msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v1}/approve`, { acceptedScreens: ['staff:A register'] }, gloria);
    ok('The person who made the change cannot approve it', r.status === 403 && /somebody else/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v1}/approve`, {}, second);
    ok('A second person must accept each difference the suite found', r.status === 400 && /staff A register/.test(msgOf(r)), msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v1}/approve`, { acceptedScreens: ['staff:A register'] }, second);
    ok('…and once they have, it is approved, by them', r.status < 300 && r.body?.stage === 'approved' && r.body?.approverName === 'Second Person', msgOf(r));
    let bad = null; try { await tdb.query(`UPDATE platform.theme_version SET approver_id=author_id WHERE id=$1`, [v1]); } catch (e) { bad = e.message; }
    ok('The database itself refuses an approver who is the author', !!bad && /approver_not_author/.test(bad), bad);
    r = await api('POST', `/api/theme/admin/versions/${v1}/publish`, {}, gloria);
    ok('It is published as version 1', r.status < 300 && r.body?.stage === 'published' && r.body?.version === 1, msgOf(r));

    section('4. Both apps read it');
    r = await api('GET', '/api/theme');
    ok('The staff app is sent the published values', r.body?.version === 1 && r.body.staff['--lg-fs-md'] === '14px' && r.body.staff['--lg-page'] === '#f0f2f4', JSON.stringify(r.body?.staff));
    const etag = r.headers.get('etag');
    const r304 = await fetch(BASE + '/api/theme', { headers: { ...H, 'If-None-Match': etag } });
    ok('…with an ETag, so an unchanged theme costs a 304', !!etag && r304.status === 304, `${etag} ${r304.status}`);
    r = await api('GET', '/api/theme/css');
    ok('…and as a stylesheet', /:root\{[^}]*--lg-fs-md:14px/.test(r.text), r.text.slice(0, 160));
    r = await api('GET', '/api/portal/theme', null, null, { 'X-App-Version': '0.1.0', 'X-Theme-Schema': '1' });
    ok('The resident app is sent its own values', r.body?.version === 1 && r.body.resident['type.body'] === 16 && r.body.resident['colors.accent'] === '#b38a14', JSON.stringify(r.body?.resident));
    r = await api('GET', '/api/portal/theme', null, null, {});
    ok('The oldest resident app (no version headers at all) is still answered with a schema it reads', r.status === 200 && r.body?.schemaVersion === 1 && r.body?.version === 1);

    section('5. Preview, and rollback in one step');
    r = await api('POST', '/api/theme/admin/versions', { reason: 'Warmer accent' }, second);
    const v2 = r.body?.id;
    await api('PATCH', `/api/theme/admin/versions/${v2}`, { tokens: { staff: { '--lg-fs-md': '14px' }, resident: { 'colors.accent': '#a3700d' } } }, second);
    r = await api('POST', `/api/theme/admin/versions/${v2}/submit`, {}, second);
    ok('A second change goes to test', r.body?.stage === 'in_test', msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v2}/preview`, {}, gloria);
    const ticket = r.body?.ticket;
    ok('A preview link is issued for it', !!ticket);
    r = await api('GET', `/api/portal/theme?preview=${encodeURIComponent(ticket)}`);
    ok('The resident app opened with that link wears the in-test theme', r.body?.preview === true && r.body?.resident?.['colors.accent'] === '#a3700d');
    r = await api('GET', `/api/portal/theme?preview=${encodeURIComponent(ticket.replace(/.$/, ticket.endsWith('A') ? 'B' : 'A'))}`);
    ok('…and a tampered link is refused', r.status === 403, String(r.status));
    r = await api('GET', '/api/portal/theme');
    ok('…while everybody else still has version 1', r.body?.resident?.['colors.accent'] === '#b38a14');
    await api('POST', `/api/theme/admin/versions/${v2}/regression`, { screens: [{ app: 'resident', name: 'Home', changedPixels: 50, changedPercent: 0.1 }] }, second);
    r = await api('POST', `/api/theme/admin/versions/${v2}/approve`, { acceptedScreens: ['resident:Home'] }, gloria);
    ok('Approved by the other person', r.body?.stage === 'approved', msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v2}/publish`, {}, gloria);
    ok('Published as version 2, and version 1 is kept as the previous one', r.body?.version === 2 && (await val(`SELECT stage FROM platform.theme_version WHERE id=$1`, [v1])) === 'superseded');
    r = await api('PATCH', `/api/theme/admin/versions/${v2}`, { tokens: { staff: {}, resident: {} } }, gloria);
    ok('A published version can never be edited', r.status === 400, msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v1}/restore`, {}, gloria);
    ok('A restore without a reason is refused', r.status === 400);
    r = await api('POST', `/api/theme/admin/versions/${v1}/restore`, { reason: 'The accent was too dark on the waste tiles' }, gloria);
    ok('Version 1 is restored in one step, as version 3, saying where it came from', r.status < 300 && r.body?.version === 3 && r.body?.stage === 'published' && r.body?.restoredFrom === v1, msgOf(r));
    r = await api('GET', '/api/portal/theme');
    ok('…and the resident app is sent version 1\'s values again', r.body?.version === 3 && r.body?.resident?.['colors.accent'] === '#b38a14');
    r = await api('GET', '/api/theme/admin/versions', null, gloria);
    const acts = (r.body?.events || []).map((e) => e.action);
    ok('The history records who did each step', ['created', 'sent to test', 'regression report attached', 'approved', 'published', 'superseded', 'restored'].every((a) => acts.includes(a)), acts.join(','));

    section('5b. Checking without saving, returning to draft, withdrawing');
    r = await api('POST', '/api/theme/admin/validate', { tokens: { staff: { '--lg-ink': '#ffffff' }, resident: {} } }, gloria);
    ok('A theme can be checked without saving it', r.status < 300 && r.body?.ok === false && r.body.errors.some((e) => /Text on a card/.test(e)), msgOf(r));
    r = await api('POST', '/api/theme/admin/validate', { tokens: { staff: { '--lg-magenta-700': '#0b5e56' }, resident: { 'colors.environment': '#0b5e56' } } }, gloria);
    ok('…and the test-environment warning colour can never be themed, in either app', (r.body?.errors || []).filter((e) => /test-environment warning colour/.test(e)).length === 2, msgOf(r));
    r = await api('POST', '/api/theme/admin/versions', { reason: 'Changed my mind' }, gloria);
    const v4 = r.body?.id;
    await api('PATCH', `/api/theme/admin/versions/${v4}`, { tokens: { staff: { '--lg-fs-md': '15px' }, resident: {} } }, gloria);
    await api('POST', `/api/theme/admin/versions/${v4}/submit`, {}, gloria);
    r = await api('POST', `/api/theme/admin/versions/${v4}/reopen`, { note: 'One more change' }, gloria);
    ok('A version in test can be returned to draft', r.status < 300 && r.body?.stage === 'draft', msgOf(r));
    r = await api('POST', `/api/theme/admin/versions/${v4}/withdraw`, { note: 'Not going ahead' }, gloria);
    ok('…and withdrawn, and it never reaches either app', r.status < 300 && r.body?.stage === 'withdrawn' && (await api('GET', '/api/theme')).body?.staff?.['--lg-fs-md'] !== '15px', msgOf(r));

    section('6. A resident cannot reach the editor');
    await api('POST', '/api/portal/register', { email: 'theme@example.com', password: 'theme-Nov-2026', firstName: 'Tess', lastName: 'Theme' });
    const rtok = (await api('POST', '/api/portal/login', { email: 'theme@example.com', password: 'theme-Nov-2026' })).body?.token;
    r = await api('GET', '/api/theme/admin/versions', null, rtok);
    ok('A resident session is refused by the editor', r.status === 401 || r.status === 403, String(r.status));
    r = await api('POST', '/api/portal/theme/rejected', { reason: 'test' });
    ok('A resident app can report a theme it refused', r.status === 204, String(r.status));

    section('7. The apps apply it');
    const webTheme = read('apps/web/src/theme.ts');
    const main = read('apps/web/src/main.tsx');
    ok('The staff app applies the cached theme before it renders, then fetches the live one', main.indexOf('applyCachedTheme()') > 0 && main.indexOf('applyCachedTheme()') < main.indexOf('ReactDOM.createRoot') && /refreshTheme\(\{ immediately: true \}\)/.test(main));
    ok('…a new version arriving later is put on at the next screen change', /applyPendingTheme\(\)/.test(read('apps/web/src/App.tsx')) && /pending = doc/.test(webTheme));
    ok('…and only names tokens.css declares, as values, are written', /SAFE_NAME = \/\^--lg-\[a-z0-9-\]\+\$\//.test(webTheme) && /name\.startsWith\('--lg-brand'\)/.test(webTheme));
    ok('The resident app sends its version and the schema it reads', /'X-App-Version': opts\.appVersion, 'X-Theme-Schema': String\(THEME_SCHEMA\)/.test(themeTs));
    ok('…refuses a theme it cannot read, keeps the last good one and reports it', /const bad = checkResidentTheme/.test(themeTs) && /reportBadTheme/.test(themeTs));
    ok('…applies a background update at the next screen change', /onStateChange=\{\(\) => applyPendingResidentTheme\(\)\}/.test(read('apps/mobile/src/navigation/RootNavigator.tsx')));
    ok('…and holds the splash until the cached theme is read on a phone', /if \(!ready\) return/.test(read('apps/mobile/src/startup/ThemeProvider.tsx')));
    ok('The editor sits under Administration, Council Identity, Appearance', /key: 'appearance', label: 'Appearance', render: \(\) => <ThemeEditor/.test(read('apps/web/src/CouncilIdentity.tsx')));
  } catch (e) {
    fail++; fails.push('crashed: ' + e.message); console.error(e);
  }
  await cleanup(admin);
  console.log(`\n  THEME RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
})();
