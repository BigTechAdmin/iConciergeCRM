#!/usr/bin/env node
/* =============================================================================
 * Build 39: Changes for Claude version 9 (24 November).
 *
 * One check per item on the list, read from the source the way the other
 * mlrNN suites do, plus the two pieces of logic that can be run on their own:
 * a repeat booking's dates varied by hand, and the bank-details fingerprint
 * that makes a changed account read as not verified.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let passed = 0, failed = 0;
const ok = (name, cond, detail) => {
  if (cond) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.log(`  ✗  ${name}${detail ? `   ${detail}` : ''}`); }
};

const ai = read('apps/api/src/ai/ai.service.ts');
const srWs = read('apps/web/src/ServiceRequestsWorkspace.tsx');
const hub = read('apps/web/src/IntegrationsHub.tsx');
const dir = read('apps/api/src/integration/integration-directory.service.ts');
const vendor = read('apps/api/src/integration/vendor-integrations.service.ts');
const vendorWeb = read('apps/web/src/VendorIntegrations.tsx');
const mig = read('db/migrations/0501_changes_v9_39.sql');
const venueWs = read('apps/web/src/VenueWorkspace.tsx');
const venueSvc = read('apps/api/src/venue/venue.service.ts');
const appt = read('apps/api/src/appointments/appointments.service.ts');
const apptWs = read('apps/web/src/AppointmentsWorkspace.tsx');
const ap = read('apps/api/src/ap/ap.service.ts');

console.log('\n1. Claude AI');
const bodies = ai.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
ok('no temperature, top_p or top_k is sent to the model', !/\btemperature\s*:|\btop_p\s*:|\btop_k\s*:/.test(bodies));
ok('the default Claude model is the fastest and least expensive', /anthropic:\s*'claude-haiku-5-5'/.test(ai));
ok('the AI settings offer a list of Claude models', /BUILT_IN_MODELS/.test(srWs) && /srAiModels/.test(srWs));
ok('settings that named a retired model are moved on by the migration', /claude-3%/.test(mig) && /claude-haiku-5-5/.test(mig));

console.log('\n2 to 5. Integrations');
ok('group headings are headings, and each connection is numbered', /lg-integrations-hub__group-head/.test(hub) && /lg-integrations-hub__num/.test(hub));
for (const k of ['bingmail', 'eftsure', 'creditsense']) ok(`${k} is in the directory with a panel drawn on the screen`, new RegExp(`key: '${k}'`).test(dir) && new RegExp(`if \\(k === '${k}'\\)`).test(hub));
ok('Bing: EasyPost Direct Upload (session, PUT, end)', /get_session_id/.test(vendor) && /direct_upload\//.test(vendor) && /end_session/.test(vendor));
ok('Bing: EasyPost Address Check', /'addr_check'/.test(vendor));
ok('Bing: Returned Mail Listing and Failover Listing, read and reset', /returnedmail\.json/.test(vendor) && /failovers\.json/.test(vendor) && /reset=true/.test(vendor));
ok('Bing: JSON Mailing Queries', /'get_letter_status'/.test(vendor) && /'recent_uploads'/.test(vendor));
ok('every provider address must be on its own domain', /HOSTS\[code\]\.test/.test(vendor));
ok('the API keys are sealed by the secret store', /vendor\.apiKey/.test(read('apps/api/src/identity/secret-store.ts')) && /secrets\.seal/.test(vendor));
ok('a supplier and a direct debit show their bank verification', /BankVerificationCard kind="supplier"/.test(read('apps/web/src/ApWorkspace.tsx')) && /BankVerificationCard kind="direct_debit"/.test(read('apps/web/src/CustomerScreen.tsx')));
ok('the payment run says which suppliers are verified, and can hold the rest out', /bankVerified/.test(ap) && /Bank details not verified/.test(ap));
ok('the verification panels exist for both providers', /export function BankVerifyPanel/.test(vendorWeb) && /export function BingMailPanel/.test(vendorWeb));

console.log('\n6. Language flags');
const flags = ['au', 'gb', 'sa', 'cn', 'tw', 'vn', 'gr', 'it', 'kr', 'in', 'np', 'es'];
ok('a flag image exists for each shipped language', flags.every((f) => fs.existsSync(path.join(ROOT, 'apps/web/public/flags', `${f}.svg`))));
ok('the language picker and the Languages screen show flags', /<Flag /.test(read('apps/web/src/LanguagePicker.tsx')) && /<Flag /.test(read('apps/web/src/LanguagesAdmin.tsx')));

console.log('\n7. Set Up Your Council');
ok('templates carry every fillable column of their table', /export function withExtras/.test(read('apps/api/src/migration/loaders.extras.ts')));
ok('the wizard says how each file links to other records', /How this file links to other records/.test(read('apps/web/src/MigrationWizard.tsx')));
ok('the manual describes the joins (owners to parcels, requests to customers)', /Owners to parcels and properties/.test(read('docs/manuals/administration.md')) && /Service requests to customers and properties/.test(read('docs/manuals/administration.md')));

console.log('\n8. Backups');
ok('Administration has Backups, backing up the database of the environment it runs in', /'backups'/.test(read('apps/web/src/Modules.ts')) && /local-config-test\.ps1/.test(read('apps/api/src/ops/backup-now.service.ts')));

console.log('\n9. Appointments');
ok('a staff-confirmed appointment emails a calendar invite (.ics)', /status === 'confirmed'[\s\S]{0,600}withInvite: true/.test(appt) && /text\/calendar/.test(appt));
ok('the appointments calendar has an Agenda of past and upcoming', /'Agenda'/.test(apptWs) && /'Past and upcoming'/.test(apptWs));

console.log('\n10 and 11. Service request types');
ok('guidance and customer text are formatted text (HTML), sanitised on save', /<RichText/.test(srWs) && /richOrNull/.test(read('apps/api/src/servicerequests/sr.service.ts')));
ok('residents are sent the plain text of formatted guidance', /htmlToPlainText/.test(read('apps/api/src/portal/portal.service.ts')));
ok('division, department, section and team follow a chosen structure', /sr_sync_structure/.test(mig) && /srStructure/.test(srWs) && /teamId/.test(srWs));

console.log('\n12 and 13. Login and forms');
ok('the login logo and council name are centred', /lg-login__brand--centred/.test(read('apps/web/src/Login.tsx')));
ok('a top-level drawer opens as a page, not a right-hand panel', /asPage = page \?\? \(depth === 0/.test(read('apps/web/src/Drawer.tsx')));
ok('Viewing property offers Guided steps or List', /lg\.propertyLayout/.test(read('apps/web/src/PropertyDrawer.tsx')));

console.log('\n14. Title types');
ok('title types filter by state or territory', /Every state/.test(read('apps/web/src/TitleTypes.tsx')));

console.log('\n15. Venue form');
ok('no Opens or Closes column; business hours relabelled', !/'Opens', 'Closes'/.test(venueWs) && /'Business hours from', 'Business hours to'/.test(venueWs));
ok('copy Monday to all days, and Saturday to Sunday', /Copy Monday to all days/.test(venueWs) && /Copy Saturday to Sunday/.test(venueWs));
ok('available on public holidays, respected for staff and residents', /Available on public holidays/.test(venueWs) && /available_public_holidays/.test(venueSvc) && /closed on public holidays/.test(venueSvc));
ok('the Pricing tab is gone; Events and Facilities and Bookings and payment take its place', !/\['pricing', 'Pricing'\]/.test(venueWs) && /'Events and Facilities'/.test(venueWs) && /'Bookings and payment'/.test(venueWs));
ok('latitude and longitude sit under the address', venueWs.indexOf('Location / address</label>') < venueWs.indexOf('Latitude (map)') && venueWs.indexOf('Latitude (map)') - venueWs.indexOf('Location / address</label>') < 1200);

console.log('\n16. Venue booking form');
ok('guided steps or list, hirer first, price last', /BOOKING_STEPS = \['Hirer and venue', 'Date and time', 'Event details', 'Price'\]/.test(venueWs));
ok('the number of attendees is required', /No of attendees <span className="lg-req">\*<\/span>/.test(venueWs) && /Number\(f\.attendees\) > 0/.test(venueWs));
ok('a repeat can end on a date, and its dates can be added or removed', /End on/.test(venueWs) && /removeDates/.test(venueWs) && /addDates/.test(venueSvc));
ok('a clash offers other free times', /That time clashes\. Free times of the same length/.test(venueWs));
ok('venues are searched by capacity, facilities and event type', /vFilter\.amenity/.test(venueWs) && /v\.eventTypes\.includes\(f\.eventType\)/.test(venueWs));
ok('closures are taken out of the times and days offered', /dayClosures/.test(venueSvc) && /is closed that day/.test(venueSvc));
ok('the resident app requires the number of attendees too', /Please enter the number of attendees/.test(read('apps/mobile/src/screens/NewVenueBookingScreen.tsx')));

console.log('\n17 and 18. Browse Venues and Bookings Calendar');
ok('Availability beside Book now, and From $X/hr from the Fees module', />Availability<\/button>/.test(venueWs) && /fromHourly/.test(venueWs) && /v\.fromHourly =/.test(venueSvc));
ok('the Bookings Calendar has Month and Agenda', /function MonthGrid/.test(venueWs) && /v === 'list' \? 'agenda'/.test(venueWs));

console.log('\n19. Google Maps');
ok('the content security policy lets the Maps script load', /GOOGLE_MAPS_SCRIPT/.test(read('apps/web/serve.cjs')) && /maps\.googleapis\.com/.test(read('apps/api/src/main.ts')));

console.log('\nThe migration');
const body = mig.replace(/--[^\n]*/g, '');
ok('0501 deletes, drops and truncates nothing', !/\bDELETE\s+FROM\b|\bDROP\s+(TABLE|COLUMN|SCHEMA)\b|\bTRUNCATE\b/i.test(body));

console.log('\nThe logic');
try {
  const dist = path.join(ROOT, 'apps/api/dist');
  const vf = fs.readdirSync(path.join(dist, 'venue')).find((f) => f === 'venue.service.js');
  const { VenueService } = require(path.join(dist, 'venue', vf));
  const v = Object.create(VenueService.prototype);
  const base = v.expandOccurrences('2026-12-08T00:00:00.000Z', '2026-12-08T02:00:00.000Z', { frequency: 'weekly', count: 4 });
  const varied = v.expandOccurrences('2026-12-08T00:00:00.000Z', '2026-12-08T02:00:00.000Z', { frequency: 'weekly', count: 4, removeDates: [base[1].startAt.slice(0, 10)], addDates: ['2027-01-20'] });
  ok('a repeat of four weekly dates gives four', base.length === 4, String(base.length));
  ok('removing one date and adding one keeps four, in date order, with the added date', varied.length === 4 && !varied.some((o) => o.startAt === base[1].startAt) && varied.some((o) => o.startAt.slice(0, 10) === '2027-01-20') && varied.every((o, i, a) => i === 0 || a[i - 1].startAt < o.startAt), JSON.stringify(varied.map((o) => o.startAt.slice(0, 10))));
  const until = v.expandOccurrences('2026-12-08T00:00:00.000Z', '2026-12-08T02:00:00.000Z', { frequency: 'weekly', until: '2026-12-29' });
  ok('a repeat that ends on a date stops there', until.length >= 3 && until.length <= 4, String(until.length));
  const { VendorIntegrationsService } = require(path.join(dist, 'integration', 'vendor-integrations.service.js'));
  const h1 = VendorIntegrationsService.detailsHash('062-000', '1234 5678', 'Acme Pty Ltd');
  ok('the same details give the same fingerprint, however they are typed', h1 === VendorIntegrationsService.detailsHash('062000', '12345678', ' acme  pty ltd '));
  ok('a changed account number gives a different fingerprint', h1 !== VendorIntegrationsService.detailsHash('062-000', '1234 5679', 'Acme Pty Ltd'));
} catch (e) {
  ok('the compiled services can be loaded (build the API first)', false, String(e && e.message || e));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
