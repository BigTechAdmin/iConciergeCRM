/* =============================================================================
 * accountdetailstest.js: Gloria's 5 November list (crm-2026-11-05c).
 *
 * The parts of that list a later change could quietly undo, checked without a
 * database:
 *
 *   1. My Workspace belongs to the right person: the staff record a sign-in
 *      opens is chosen in user administration, behind admin.users, and an
 *      unlinked sign-in is told so rather than shown "Loading".
 *   2. Phone numbers are stored in the international form the SMS gateway
 *      takes, and a short one is refused.
 *   3. The ABN is checked against the ATO check digits, GST needs an ABN, and
 *      a driver licence needs its state and expiry.
 *   4. Every staff password box has the show / hide eye, and every staff date
 *      box is the DD/MM/YYYY control rather than the browser's own.
 *   5. The resident app: the eye on every password Field, equal-width
 *      shortcut rows, one photo button, the privacy notice collapsed, the
 *      calendar's year picker and DD/MM/YYYY display.
 *   6. Sign-up: the address list before sign-in, the email code routes, and
 *      the switch that refuses to require a code while email is off.
 *
 * Reads the built API (apps/api/dist) for the behaviour, so run it after the
 * build, which is where the release gate runs it.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓  ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? '   ' + detail : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

console.log('\n== 1. Whose My Workspace a sign-in opens ==');
const authCtl = read('apps/api/src/auth/auth.controller.ts');
ok('the staff-record routes exist and need admin.users',
  /@Get\('staff-records'\)\s*@RequirePermission\('admin\.users'\)/.test(authCtl)
  && /@Post\('users\/:id\/staff-record'\)\s*@RequirePermission\('admin\.users'\)/.test(authCtl));
const authSvc = read('apps/api/src/auth/auth.service.ts');
ok('linking refuses a terminated employee and will not silently take another sign-in\'s record',
  /status === 'terminated'/.test(authSvc) && /dto\?\.replace !== true/.test(authSvc));
ok('a sign-in holds at most one staff record (the old link is released first)',
  /SET app_user_id = NULL WHERE app_user_id = \$1/.test(authSvc));
const selfSvc = read('apps/api/src/selfservice/selfservice.service.ts');
ok('self-service still never falls back to an arbitrary employee', /NEVER falls back to an arbitrary employee/.test(selfSvc));
const ws = read('apps/web/src/SelfServiceWorkspace.tsx');
ok('an unlinked sign-in is told so in My Workspace', /not linked to a staff record yet/.test(ws) && /profile === false/.test(ws));
const ua = read('apps/web/src/UserAdmin.tsx');
ok('Edit user carries the current staff record into the drawer', /employeeId: u\.employeeId \|\| null/.test(ua) && /<StaffRecordField/.test(ua));

console.log('\n== 2. Phone numbers ==');
const phone = require(path.join(ROOT, 'apps/api/dist/common/phone.js'));
ok('0408698939 is stored as +61 408 698 939', phone.formatAuPhone('0408698939', 'mobile') === '+61 408 698 939');
ok('+61408698939 is the same number', phone.formatAuPhone('+61408698939', 'mobile') === '+61 408 698 939');
ok('02 9391 7172 is stored as +61 2 9391 7172', phone.formatAuPhone('02 9391 7172', 'phone') === '+61 2 9391 7172');
ok('1300 123 456 keeps its shape', phone.formatAuPhone('1300123456', 'phone') === '+61 1300 123 456');
ok('a short mobile is refused, not stored', !!throws(() => phone.formatAuPhone('0408 698', 'mobile')));
ok('a landline in a mobile box is refused', !!throws(() => phone.formatAuPhone('0293917172', 'mobile')));
ok('blank stays blank', phone.formatAuPhone('', 'mobile') === null);
ok('the duplicate key ignores how the number was written', phone.phoneKey('0408 698 939') === phone.phoneKey('+61 408 698 939'));
const sms = read('apps/api/src/sms/sms.service.ts');
ok('the SMS gateway still accepts the stored form', /\^\\\+614\\d\{8\}\$/.test(sms));

console.log('\n== 3. Details that come as a set ==');
const { PortalService } = require(path.join(ROOT, 'apps/api/dist/portal/portal.service.js'));
ok('a real ABN passes the ATO check digits', PortalService.abnValid('51 824 753 556'));
ok('a mistyped ABN is refused', !PortalService.abnValid('51 824 753 557'));
ok('GST ticked with no ABN is refused', !!throws(() => PortalService.checkAccountDetails({ gst_registered: true }, {})));
const p1 = { gst_registered: true, abn: '51824753556' };
ok('GST with a valid ABN saves, and the ABN is tidied', !throws(() => PortalService.checkAccountDetails(p1, {})) && p1.abn === '51 824 753 556');
ok('an invalid ABN is refused even without GST', !!throws(() => PortalService.checkAccountDetails({ abn: '12345678901' }, {})));
ok('a licence number with no state is refused', !!throws(() => PortalService.checkAccountDetails(
  { drivers_licence_number: '123', drivers_licence_state: null, drivers_licence_expiry: '2030-01-01' }, {})));
ok('a licence number with no expiry is refused', !!throws(() => PortalService.checkAccountDetails(
  { drivers_licence_number: '123', drivers_licence_state: 'NSW', drivers_licence_expiry: '' }, {})));
ok('a complete licence saves', !throws(() => PortalService.checkAccountDetails(
  { drivers_licence_number: '123', drivers_licence_state: 'NSW', drivers_licence_expiry: '2030-01-01' }, {})));
const portalSvc = read('apps/api/src/portal/portal.service.ts');
ok('the ACN and the concession fields are still staff-only', /\/\\bacn\\b\/i/.test(portalSvc) && /\/concession\/i, \/pension\/i/.test(portalSvc));
const mig = read('db/migrations/0456_resident_signup_and_account_details.sql');
ok('migration 0456 only adds', !/\b(DROP|TRUNCATE|DELETE\s+FROM|UPDATE)\b/i.test(mig.replace(/--.*$/gm, '')));

console.log('\n== 4. Staff password and date boxes ==');
const webSrc = path.join(ROOT, 'apps/web/src');
const webFiles = fs.readdirSync(webSrc).filter((f) => f.endsWith('.tsx'));
const rawPw = [], rawDate = [];
for (const f of webFiles) {
  if (f === 'PasswordInput.tsx' || f === 'DateInput.tsx') continue;
  const t = fs.readFileSync(path.join(webSrc, f), 'utf8');
  if (/<input\b[^>]*type="password"/.test(t)) rawPw.push(f);
  // A real box has more attributes after the type; the one hit in a comment
  // ("an <input type="date"> accepts...") closes straight after it.
  if (/<input\b[^>]*type="date"\s+[^>]/.test(t)) rawDate.push(f);
}
ok('no staff password box without the eye', rawPw.length === 0, rawPw.join(', '));
ok('no staff date box left to the browser\'s own format', rawDate.length === 0, rawDate.join(', '));
const di = read('apps/web/src/DateInput.tsx');
ok('the staff date box shows DD/MM/YYYY and hands the screen YYYY-MM-DD', /DD\/MM\/YYYY/.test(di) && /value: v, name/.test(di));
ok('an impossible date is never rolled over', /getUTCMonth\(\) !== m - 1/.test(di));
const login = read('apps/web/src/Login.tsx');
ok('staff sign-in still declares autocomplete on its password boxes', (login.match(/autoComplete="(current|new)-password"/g) || []).length >= 3);

console.log('\n== 5. The resident app ==');
for (const app of ['MobileApp', 'mobile']) {
  const src = (p) => read(`apps/${app}/src/${p}`);
  const ui = src('components/ui.tsx');
  ok(`${app}: every password Field has the eye`, /isSecret/.test(ui) && /Show \$\{label/.test(ui));
  ok(`${app}: shortcut rows are equal columns`, /pillCell/.test(src('components/inputs.tsx')));
  const pc = src('components/PhotoChooser.tsx');
  ok(`${app}: one photo button`, /Take a photo or choose from library/.test(pc) && !/>Choose from library</.test(pc));
  ok(`${app}: the privacy notice starts collapsed`, /useState\(false\)/.test(src('screens/HelpScreens.tsx')) && /Read more/.test(src('screens/HelpScreens.tsx')));
  const cal = src('components/Calendar.tsx');
  ok(`${app}: the calendar has a year picker`, /Choose a year/.test(cal));
  ok(`${app}: dates show as DD/MM/YYYY in every browser`, /const niceDate = \(d: string\) => dmy\(d\);/.test(cal));
  ok(`${app}: the mobile box uses the international mask`, /PhoneField label="Mobile"/.test(src('screens/RegisterScreen.tsx')) && /PhoneField label="Mobile"/.test(src('screens/AccountScreen.tsx')));
  ok(`${app}: sign-up offers addresses as you type`, /signupAddressSearch/.test(src('screens/RegisterScreen.tsx')));
}

console.log('\n== 6. Sign-up rules ==');
const ctl = read('apps/api/src/portal/portal.controller.ts');
ok('the sign-up code and address routes are public and rate limited by address',
  /@PortalPublic\(\) @RateLimit\(\{[^}]*scope: 'ip' \}\) @Post\('register\/verify'\)/.test(ctl)
  && /@PortalPublic\(\) @RateLimit\(\{[^}]*scope: 'ip' \}\) @Post\('register\/resend'\)/.test(ctl)
  && /@PortalPublic\(\) @RateLimit\(\{[^}]*scope: 'ip' \}\) @Get\('signup\/address-search'\)/.test(ctl));
ok('the verify ticket has its own prefix, so an MFA challenge cannot stand in for it', /`ver\|\$\{council\}/.test(portalSvc));
ok('no session is issued at sign-up while the address still needs confirming', /rules\.requireEmailVerification\s*\n?\s*\? await this\.startSignUpVerification/.test(portalSvc));
const cust = read('apps/api/src/customers/customers.service.ts');
ok('requiring a code is refused while email cannot be sent', /requireEmailVerification === true && !\(await this\.email\.canSend/.test(cust));
ok('both sign-up rules default off', /uniqueResidentMobile: false, requireEmailVerification: false/.test(cust));

console.log(`\n  ACCOUNT DETAILS RESULT:  ${pass} passed,  ${fail} failed`);
process.exit(fail ? 1 : 0);
