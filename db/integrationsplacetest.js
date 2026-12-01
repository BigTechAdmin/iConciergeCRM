/* =============================================================================
 * LGERP: every outside system is set up under Administration, Integrations
 * (Gloria, 10 November: "make sure all integrations are under the integration
 * section"). Static: reads the source.
 *
 *   - Every connection in the directory is set up either as a panel on the
 *     Integrations screen or on a screen of its own listed under Integrations
 *     in the menu.
 *   - Every panel the directory names is drawn by the Integrations screen.
 *   - No other screen draws a connection's settings; a module that uses one
 *     shows the pointer to Integrations instead.
 *   - The email account has left Document Templates.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web', 'src');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }

const dir = read('apps/api/src/integration/integration-directory.service.ts');
const hub = read('apps/web/src/IntegrationsHub.tsx');
const app = read('apps/web/src/App.tsx');

const entries = [...dir.matchAll(/add\(\{ key: '([a-z0-9]+)'[^\n]*?(panel: '([a-z0-9]+)'|open: \{ nav: '([a-z0-9]+)')/g)]
  .map((m) => ({ key: m[1], panel: m[3] || null, nav: m[4] || null }));
ok('The directory lists the outside systems', entries.length >= 25, `${entries.length} connections`);

const ownScreen = new Set(((hub.match(/const OWN_SCREEN = new Set\(\[([^\]]*)\]\)/) || [])[1] || '').match(/'([a-z0-9]+)'/g)?.map((x) => x.replace(/'/g, '')) || []);
const panelsDrawn = new Set([...hub.matchAll(/if \(k === '([a-z0-9]+)'\)/g)].map((m) => m[1]));
const missingPanels = entries.filter((e) => e.panel && !panelsDrawn.has(e.panel)).map((e) => e.key);
ok('Every connection set up on the Integrations screen has its panel drawn there', missingPanels.length === 0, missingPanels.join(', '));

// The menu's Integrations group: the navs listed between "sub: 'Integrations'" and the end of its items.
const integrationsMenu = (app.split("sub: 'Integrations', items: [")[1] || '').split('\n              ],')[0];
const menuNavs = new Set([...integrationsMenu.matchAll(/onNav\('([a-z0-9]+)'\)/g)].map((m) => m[1]));
const notInMenu = [...ownScreen].filter((n) => !menuNavs.has(n));
ok('Every connection with a screen of its own is listed under Integrations in the menu', ownScreen.size > 0 && notInMenu.length === 0, notInMenu.join(', ') || [...menuNavs].join(', '));

// An entry that opens a module screen is allowed only when there is nothing to set up (the work lives in the module).
const NOTHING_TO_SET_UP = new Set(['payroll']);
const elsewhere = entries.filter((e) => e.nav && !ownScreen.has(e.nav) && !NOTHING_TO_SET_UP.has(e.key)).map((e) => `${e.key} -> ${e.nav}`);
ok('No connection is set up inside the module that uses it', elsewhere.length === 0, elsewhere.join(', '));

// The settings components are drawn only by the Integrations screen (or a screen listed under Integrations).
const SETTINGS = ['EmailSettings', 'SmsSettingsPanel', 'M365SettingsPanel', 'EftposSettingsPanel', 'ContentManagerConnector', 'AbrSettingsPanel', 'EmailInSettings',
  'AiSettings', 'PaybleSettings', 'IdentityConfig', 'PortalSettings', 'FuelFeed', 'ContactCentreSettings'];
const ALLOWED = new Set(['IntegrationsHub.tsx', 'GisSettings.tsx', 'EdrmsDropFolder.tsx']);
const strays = [];
for (const f of fs.readdirSync(WEB).filter((n) => n.endsWith('.tsx'))) {
  if (ALLOWED.has(f)) continue;
  const src = fs.readFileSync(path.join(WEB, f), 'utf8');
  for (const c of SETTINGS) if (new RegExp(`<${c}[\\s/>]`).test(src)) strays.push(`${f}: <${c}>`);
}
ok('No other screen draws a connection\'s settings', strays.length === 0, strays.join(', '));
ok('…single sign-on\'s provider settings are in Integrations, and Users & Roles keeps only the sign-in policy',
  /<SsoSettings[^\n]{0,120}part="provider"/.test(hub) && /<SsoSettings[^\n]{0,120}part="policy"/.test(read('apps/web/src/UserAdmin.tsx')));
ok('…the ATO channel is set up in Integrations, and Single Touch Payroll only shows whether it is ready',
  /<SbrChannelPanel[^>]*inIntegrations/.test(hub) && !/<SbrChannelPanel[^>]*inIntegrations/.test(read('apps/web/src/StpWorkspace.tsx')));
ok('…the wallet passes and the other ticketing platform are set up in Integrations',
  /<TicketingSettings[^\n]{0,120}part="integrations"/.test(hub) && /<TicketingSettings canConfig=\{canConfig\} flash=\{setFlash\} \/>/.test(read('apps/web/src/TicketingWorkspace.tsx')));

const tpl = read('apps/web/src/DocumentTemplates.tsx');
ok('The email account has left Document Templates', !/<EmailSettings/.test(tpl) && !/label: 'Email account'/.test(tpl) && /<IntegrationPointer integration="email"/.test(tpl));
ok('…and the menu entry no longer names it', !/letterhead, email account/.test(read('apps/web/src/Modules.ts')));
ok('A pointer opens Integrations at that connection', /tab: integration/.test(read('apps/web/src/IntegrationPointer.tsx')) && /case 'integrations': onNav\('integrations' as Nav\); setIntegrationKey\(tab \|\| null\)/.test(app) && /initial=\{integrationKey\}/.test(app));
ok('The directory reads status only: no secret is ever selected', !/SELECT[^`]*\b(client_secret|webhook_secret|api_secret|private_key|apple_certificate|google_service_account|external_secret)\b(?!\s+IS)/i.test(dir));

console.log(`\n  INTEGRATIONS PLACE RESULT:  ${pass} passed,  ${fail} failed`);
if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
