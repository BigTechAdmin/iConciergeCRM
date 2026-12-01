/* =============================================================================
 * LGERP build 22: multilingual staff and resident apps.
 *
 *   1. Languages: English always; the others switched on by the council; Arabic
 *      right to left.
 *   2. The catalogue boundary: only the product's own wording is translated;
 *      record data is never translated, stored or sent; values in a phrase are
 *      put back without being sent.
 *   3. Translations are kept; a person's correction always wins; translating
 *      everything now; stopping.
 *   4. Each person's own choice, staff and resident.
 *   5. Both apps wired: the page translator, the pickers, the admin screen.
 * The server runs with LGERP_TRANSLATE_STUB=1, which stands in for the AI
 * provider (it marks each phrase with its language) so nothing leaves the test.
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const KEYRING = path.join(os.tmpdir(), `lgerp-mlr22-keyring-${process.pid}.json`);

const TEST_DB = 'lgerp_mlr22test';
const PORT = 4429;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok, extra = {}) {
  const headers = { ...H, ...extra }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msgOf = (r) => String(r?.body?.message || r?.text || '').slice(0, 240);
/** A calendar date, built from local components (never toISOString). */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plusDays = (n) => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const plusDaysFrom = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asYmd = (v) => (v instanceof Date ? ymd(v) : String(v || '').slice(0, 10));
/** Source with comment furniture stripped, so a check never passes on a comment. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/[^\n]*/gm, '$1');

let apiProc = null, tdb = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP 22 self-test, building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  // Checked before the server starts: reading every source file is heavy, and is
  // not something to do beside a running server on a small machine.
  const catalogueCurrent = (() => { try { execSync('node gen-i18n-catalogue.js --check', { cwd: __dirname, stdio: 'ignore' }); return true; } catch { return false; } })();
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(ROOT, 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, TZ: 'UTC', PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, MAINTENANCE: 'false', JOB_WORKER: 'false',
      LGERP_SECRET_KEY_FILE: KEYRING, AGENCY_DISPATCH: 'false', TRANSCRIPT_POLL: 'false', LGERP_TRANSLATE_STUB: '1' }, stdio: process.env.MLR_DEBUG ? 'inherit' : 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  tdb = quietPool({ connectionString: testUrl.toString() });
  try {
    const one = async (q, p = []) => (await tdb.query(q, p)).rows[0] || null;
    const login = async (u, p) => (await api('POST', '/api/auth/login', { username: u, password: p })).body?.token;
    const staff = await login('gloria', 'lgerp');
    ok('The administrator signs in', !!staff);
    const P = (p, b, t = staff) => api('POST', p, b, t);
    const G = (p, t = staff) => api('GET', p, null, t);
    const PUT = (p, b, t = staff) => api('PUT', p, b, t);



    const cat = JSON.parse(read(path.join(ROOT, 'apps', 'api', 'i18n', 'catalogue.json')));
    const T = (lang, texts, extra = {}) => api('POST', '/api/i18n/translate', { lang, texts }, null, extra);
    const cust = (await one(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`));
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'lang.a@example.test', crypt('LgA1!xxx', gen_salt('bf',10)), true, now())`, [cust.id]);
    const tA = (await api('POST', '/api/portal/login', { email: 'lang.a@example.test', password: 'LgA1!xxx' })).body?.token;

    /* ===================================================================== */
    section('1. Languages');
    const all = (await G('/api/i18n/admin/languages')).body;
    ok('The NSW community languages are offered for switching on, with English always on', ['ar', 'zh-Hans', 'zh-Hant', 'vi', 'el', 'it', 'ko', 'hi', 'ne', 'es'].every((c) => all.some((l) => l.code === c && !l.isEnabled)) && all.find((l) => l.code === 'en').isEnabled === true, all.map((l) => l.code).join());
    ok('Each is named in its own script, and Arabic reads right to left', all.find((l) => l.code === 'ar').nativeName === 'العربية' && all.find((l) => l.code === 'ar').rtl === true && all.find((l) => l.code === 'vi').rtl === false);
    let pub = (await api('GET', '/api/i18n/languages')).body;
    ok('Before any is switched on, only English is offered, and the list is open before sign-in', Array.isArray(pub) && pub.length === 1 && pub[0].code === 'en');
    ok('English cannot be switched off', (await PUT('/api/i18n/admin/languages/en', { isEnabled: false })).status === 400);
    for (const c of ['ar', 'vi']) await PUT(`/api/i18n/admin/languages/${c}`, { isEnabled: true });
    pub = (await api('GET', '/api/i18n/languages')).body;
    ok('Switched on, Arabic and Vietnamese are offered to everyone', pub.length === 3 && pub.some((l) => l.code === 'ar' && l.rtl) && pub.some((l) => l.code === 'vi'));
    ok('Switching languages needs configuration rights', /@RequirePermission\('admin\.config'\) @Put\('languages\/:code'\)/.test(read(path.join(API, 'i18n', 'i18n.controller.ts'))));

    /* ===================================================================== */
    section('2. Only the product\'s own wording is translated');
    ok('The catalogue of the product\'s wording is current with the source', catalogueCurrent);
    ok('A sample person\'s name in the source is not treated as wording', !cat.strings.includes('Gloria Jean'));
    ok('…and it is large: every screen of both apps and the server\'s messages', cat.strings.length > 20000 && cat.patterns.length > 3000, `${cat.strings.length} strings, ${cat.patterns.length} patterns`);
    const phrase = cat.strings.find((s2) => s2 === 'Certificates & maps') || cat.strings.find((s2) => /^[A-Z][a-z]+ [a-z]+/.test(s2));
    const pat = cat.patterns.find((p) => /^[A-Z][^{}]{8,}\{0\}[^{}]{4,}$/.test(p));
    const filled = pat.replace('{0}', 'INV98765');
    const secret = `${cust.full_name}, 12 Secret Street, Example NSW`;
    const r1 = await T('ar', [phrase, filled, secret, 'CO000123', '']);
    ok('A phrase of the product is translated', r1.status < 300 && typeof r1.body.translations[phrase] === 'string' && r1.body.translations[phrase].startsWith('⟦ar⟧'), JSON.stringify(r1.body).slice(0, 200));
    ok('A phrase with a value in it is translated with the value put back unchanged', typeof r1.body.translations[filled] === 'string' && r1.body.translations[filled].includes('INV98765'), `${pat} -> ${r1.body.translations[filled]}`);
    ok('A resident\'s name and address, and a reference number, are not translated', !(secret in r1.body.translations) && !('CO000123' in r1.body.translations));
    const stored = (await tdb.query(`SELECT source_text FROM property.i18n_translation WHERE lang='ar'`)).rows.map((x) => x.source_text);
    ok('…nor stored, nor sent: only catalogue phrases are kept, and the value was never part of what was translated', stored.includes(phrase) && stored.includes(pat) && !stored.some((x) => x.includes(cust.full_name) || x.includes('INV98765') || x.includes('Secret Street')));
    const svc = read(path.join(API, 'i18n', 'i18n.service.ts'));
    ok('The service only ever hands catalogue keys to the AI provider', /const m = this\.match\(t\); if \(m\) wanted\.set\(t, m\)/.test(svc) && /translateKeys\(council, lang, missing\)/.test(svc) && /JSON\.stringify\(batch\)/.test(svc));
    ok('English, and a language that is not switched on, come back untouched', Object.keys((await T('en', [phrase])).body.translations).length === 0 && Object.keys((await T('ko', [phrase])).body.translations).length === 0);
    ok('A request is limited in size', (await T('ar', Array.from({ length: 301 }, () => phrase))).status === 400);
    const before = Number((await one(`SELECT count(*) AS n FROM property.i18n_translation WHERE lang='ar'`)).n);
    await T('ar', [phrase]);
    ok('A phrase is translated once and kept', Number((await one(`SELECT count(*) AS n FROM property.i18n_translation WHERE lang='ar'`)).n) === before);
    ok('A field label that reads like a name is still wording: First Name, Last Name', cat.strings.includes('First Name') && cat.strings.includes('Last Name'));
    const rUp = await T('vi', ['MY SERVICES', 'GLORIA JEAN']);
    ok('A heading the app shows in capitals is translated as its phrase, in capitals; a name in capitals is not', rUp.status < 300 && rUp.body.translations['MY SERVICES'] === '⟦vi⟧ My Services'.toLocaleUpperCase('vi') && !('GLORIA JEAN' in rUp.body.translations), JSON.stringify(rUp.body));
    ok('A server message a person can read is in the catalogue too', cat.strings.includes('That property is not on your account.') || cat.strings.some((s2) => /is not on your account/.test(s2)));

    /* ===================================================================== */
    section('3. Corrections and translating everything now');
    ok('A correction is only for a phrase of the product', (await P('/api/i18n/admin/languages/ar/translations', { sourceText: secret, translated: 'x' })).status === 400);
    ok('…and keeps its placeholders', (await P('/api/i18n/admin/languages/ar/translations', { sourceText: pat, translated: 'بلا قيمة' })).status === 400);
    const corr = await P('/api/i18n/admin/languages/ar/translations', { sourceText: phrase, translated: 'الشهادات والخرائط' });
    ok('A person corrects a translation', corr.status < 300 && corr.body?.origin === 'manual' && corr.body?.translated === 'الشهادات والخرائط', msgOf(corr));
    ok('…and the correction is what everyone sees', (await T('ar', [phrase])).body.translations[phrase] === 'الشهادات والخرائط');
    ok('Corrections are found by searching', (await G(`/api/i18n/admin/languages/ar/translations?q=${encodeURIComponent('الشهادات')}`)).body.some((x) => x.sourceText === phrase));
    const pf = await P('/api/i18n/admin/languages/ar/prefill', {});
    ok('Translate everything now starts a run', pf.status < 300 && pf.body?.prefillStatus === 'running', msgOf(pf));
    ok('…once at a time', (await P('/api/i18n/admin/languages/ar/prefill', {})).status === 400);
    let st = null; for (let i = 0; i < 240; i++) { st = (await G('/api/i18n/admin/languages')).body.find((l) => l.code === 'ar'); if (st.prefillStatus !== 'running') break; await sleep(1000); }
    const size = (await G('/api/i18n/admin/catalogue')).body.total;
    ok('…and it finishes with every phrase translated', st.prefillStatus === 'done' && st.translated === size, `${st.prefillStatus} ${st.translated}/${size} ${st.prefillError || ''}`);
    ok('…without overwriting the person\'s correction', (await T('ar', [phrase])).body.translations[phrase] === 'الشهادات والخرائط' && st.corrected === 1);
    const pv = await P('/api/i18n/admin/languages/vi/prefill', {});
    const stopped = await P('/api/i18n/admin/languages/vi/stop', {});
    ok('A run can be stopped', pv.status < 300 && ['stopped', 'done'].includes(stopped.body?.prefillStatus), stopped.body?.prefillStatus);
    await T('vi', [phrase]);
    const one2 = (await G(`/api/i18n/admin/languages/vi/translations?q=${encodeURIComponent(phrase)}`)).body[0];
    ok('A translation can be removed so it is made again', !!one2 && (await api('DELETE', `/api/i18n/admin/languages/vi/translations/${one2.id}`, null, staff)).body?.ok === true);
    ok('A speaker\'s review is recorded', (await PUT('/api/i18n/admin/languages/ar', { reviewed: true })).body.find((l) => l.code === 'ar').reviewed === true && (await api('GET', '/api/i18n/languages')).body.find((l) => l.code === 'ar').reviewed === true);

    /* ===================================================================== */
    section('4. Each person\'s own choice');
    ok('A staff member\'s choice is saved against them', (await PUT('/api/i18n/me', { language: 'ar' })).body?.language === 'ar' && (await G('/api/i18n/me')).body?.language === 'ar');
    ok('…only from the languages offered', (await PUT('/api/i18n/me', { language: 'ko' })).status === 400);
    ok('A resident\'s choice is saved on their account', (await api('POST', '/api/portal/language', { language: 'vi' }, tA)).body?.language === 'vi' && (await api('GET', '/api/portal/language', null, tA)).body?.language === 'vi');
    ok('…and nobody signed out can set it', (await api('POST', '/api/portal/language', { language: 'vi' })).status === 401);
    await PUT('/api/i18n/me', { language: '' });

    /* ===================================================================== */
    section('5. Both apps are wired');
    const main = read(path.join(WEB, 'main.tsx')), loginSrc = read(path.join(WEB, 'Login.tsx')), appx = read(path.join(WEB, 'App.tsx'));
    ok('The staff app translates the page from the first screen, with a picker on sign-in and in the account menu', /startTranslation\(\{ base: apiBaseUrl, council: councilCode \}\)/.test(main) && /<LanguagePicker className/.test(loginSrc) && /<LanguagePicker signedIn \/>/.test(appx) && /<StaffLanguageSync \/>/.test(appx));
    ok('Administration has a Languages screen', /key: 'languages', label: 'Languages'/.test(appx) && /<LanguagesAdmin /.test(appx) && JSON.parse(read(path.join(__dirname, 'fixtures', 'staff-menu-screens.json'))).some((r) => r.key === 'languages'));
    const tr = read(path.join(WEB, 'i18n.ts'));
    ok('The page translator leaves record data, form values and anything marked translate="no" alone, and sets Arabic text right to left in place', /translate="no"/.test(tr) && /textarea/.test(tr) && /data-lg-rtl/.test(tr) && /html\[data-lg-rtl\] body \* \{ unicode-bidi: plaintext; \}/.test(read(path.join(WEB, 'styles', 'base.css'))));
    for (const dir of [MOB, MOB2]) {
      const appTsx = read(path.join(dir, '..', 'App.tsx'));
      ok(`The resident app translates the page, with a picker on sign-in and in My Account (${path.basename(path.dirname(dir))})`, /startTranslation\(\{ base: apiBase, council: COUNCIL_CODE \}\)/.test(appTsx) && /<LanguageChoice \/>/.test(read(path.join(dir, 'screens', 'SignInScreen.tsx'))) && /<LanguageChoice signedIn \/>/.test(read(path.join(dir, 'screens', 'AccountScreen.tsx'))) && /<ResidentLanguageSync \/>/.test(read(path.join(dir, 'screens', 'HomeScreen.tsx'))));
    }
    ok('One page translator for both apps', read(path.join(WEB, 'i18n.ts')) === read(path.join(MOB, 'i18n', 'domTranslate.ts')) && read(path.join(MOB, 'i18n', 'domTranslate.ts')) === read(path.join(MOB2, 'i18n', 'domTranslate.ts')));
    const sec = read(path.join(__dirname, 'securitytest.js'));
    ok('The security suite drives the resident language routes', /p: '\/api\/portal\/language', how: 'session'/.test(sec));
    const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
    ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-22', ver);
    const wn = read(path.join(ROOT, 'WHATS-NEW.md'));
    ok('What\'s New records this delivery', wn.includes('multilingual staff and resident apps: build crm-2026-11-22'));
    const words = [read(path.join(WEB, 'LanguagesAdmin.tsx')), read(path.join(WEB, 'LanguagePicker.tsx')), tr, svc, read(path.join(MOB, 'components', 'LanguageChoice.tsx')), read(path.join(__dirname, 'migrations', '0487_multilingual_22.sql')), read(path.join(__dirname, 'gen-i18n-catalogue.js')), wn.slice(wn.indexOf('## Latest update'), wn.indexOf('## Earlier update'))].join('\n');
    ok('No long dashes in anything written for this build', !/[–—]/.test(words));
  } catch (e) {
    ok('The suite ran to the end without an unexpected error', false, String(e?.stack || e));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
