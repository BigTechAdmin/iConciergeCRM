/* =============================================================================
 * LGERP build 30: Pay my rates on a paid-up property shows that property, not
 * another property's balance above a form charging $0.00 (21 November 2026).
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const API = path.join(ROOT, 'apps', 'api', 'src');
const MOB = path.join(ROOT, 'apps', 'mobile', 'src');
const MOB2 = path.join(ROOT, 'apps', 'MobileApp', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
console.log('LGERP 30 self-test');
for (const dir of [MOB, MOB2]) {
  const tag = path.basename(path.dirname(dir));
  const pr = read(path.join(dir, 'screens', 'PayRatesScreen.tsx'));
  const props = read(path.join(dir, 'screens', 'PropertiesScreen.tsx'));
  ok(`My Properties passes the property pressed to Pay my rates (${tag})`, /navigate\('PayRates', \{ propertyId: p\.propertyId \}\)/.test(props));
  ok(`The property pressed is chosen, whatever its balance (${tag})`, /accounts\.find\(\(a\) => a\.propertyId === fromProperty\)/.test(pr));
  ok(`A paid-up property is shown first as THIS PROPERTY, said to be paid up (${tag})`, /const chosenPaidUp = !!chosen && owing <= 0\.005/.test(pr) && /THIS PROPERTY/.test(pr) && /are paid up to date\. There’s nothing to pay on it\./.test(pr));
  ok(`…another property's balance is offered beneath it, to pay instead (${tag})`, /Pay this account instead/.test(pr) && /YOUR OTHER ACCOUNT WITH RATES OWING/.test(pr));
  ok(`…the usual list and card form are not drawn for it, and no Pay $0.00 button (${tag})`, /owingAccounts\.length > 0 && !chosenPaidUp/.test(pr) && /opts\?\.canPayByCard && !!chosen && !chosenPaidUp/.test(pr));
  ok(`A property with no rates account linked says so (${tag})`, /doesn’t have a rates account linked to you yet/.test(pr));
}
ok('The two resident app folders are identical for the screen', read(path.join(MOB, 'screens', 'PayRatesScreen.tsx')) === read(path.join(MOB2, 'screens', 'PayRatesScreen.tsx')));
const ver = (read(path.join(API, 'version.ts')).match(/APP_BUILD = '([^']+)'/) || [])[1];
ok('The build stamp is this delivery or a later one', !!ver && ver >= 'crm-2026-11-30', ver);
ok('What\'s New records this delivery', read(path.join(ROOT, 'WHATS-NEW.md')).includes('crm-2026-11-30'));
const pr = read(path.join(MOB, 'screens', 'PayRatesScreen.tsx'));
const mine = pr.slice(pr.indexOf('THE PROPERTY PRESSED IS PAID UP'), pr.indexOf('const partAmount')) + pr.slice(pr.indexOf('{/* The property pressed has no rates account'), pr.indexOf('<Text style={styles.head}>WHAT YOU OWE</Text>'));
ok('No long dashes in anything written for this build', !/[–—]/.test(mine));
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) console.log('Failed:\n  - ' + fails.join('\n  - '));
process.exit(fail ? 1 : 0);
