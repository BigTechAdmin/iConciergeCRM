/* =============================================================================
 * LGERP — COMPANION ANIMALS.
 *
 * What this suite is for, in one line each. Every one of them is a rule the
 * Companion Animals Act 1998 (NSW) puts on a council, and every refusal is a
 * sentence an officer is shown:
 *
 *   1. IDENTIFICATION IS NOT REGISTRATION. A microchip by twelve weeks, a
 *      registration by six months. An animal can be identified and
 *      unregistered, and the register has to hold that state rather than
 *      treating it as missing data.
 *   2. A MICROCHIP NUMBER IDENTIFIES ONE ANIMAL IN THE WORLD, so a second
 *      record carrying it is refused by name, pointing at the one that has it.
 *   3. THE CATEGORY DECIDES THE FEE, AND TWO CATEGORIES ARE NIL. A working dog
 *      on rural land and an assistance animal are exempt, and an exempt
 *      registration raises no charge at all rather than a charge for nothing.
 *   4. A DESEXED FEE ON AN ANIMAL THAT IS NOT DESEXED is refused, because it is
 *      the error that costs the Companion Animals Fund money quietly.
 *   5. A LIFETIME REGISTRATION IS TAKEN ONCE. A second one is a council
 *      charging twice.
 *   6. A DECLARATION IS A PROCESS. Notice of intention, a period to object, and
 *      only then the declaration. Declaring inside the objection period is
 *      refused, because such a declaration is set aside on appeal with costs.
 *   7. THE HOLDING PERIOD IS NOT THE COUNCIL'S. Seven days unidentified,
 *      fourteen identified, and identifying an animal LENGTHENS it. Nothing
 *      irreversible happens before it runs out, except euthanasia on
 *      veterinary advice.
 *   8. AN ANIMAL DESTROYED WITH NOBODY NAMED on the record is refused.
 *   9. SEIZING AND DECLARING ARE DIFFERENT AUTHORITIES from keeping the
 *      register, proved against a real role.
 *  10. NOTHING IS TRANSMITTED to the Office of Local Government.
 *
 * It also keeps the two things the old suite proved, because they are still
 * true and still worth proving: the property action menu's dangerous dog panel
 * works end to end, and it now writes the SAME register the module reads.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TEST_DB = 'lgerp_animalstest';
const PORT = 4120;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const KEYRING = path.join(os.tmpdir(), `lgerp-animals-keyring-${process.pid}.json`);

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n== ' + t + ' =='); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const says = (r, re) => re.test(JSON.stringify(r.body || {}));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
const iso = (d) => new Date(d).toISOString();
/* A `date` column comes back from pg as a JS Date at local midnight, and
   String() on one of those reads "Tue Nov 17 2026 00:00:00 …". Compared with
   the "2026-11-17" the API answers with, that fails on a value which is in fact
   correct, so every date this suite reads out of the database goes through here
   first. Local components rather than toISOString(), which would move the day
   backwards on any machine running ahead of UTC. */
const ymd = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { fs.unlinkSync(KEYRING); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP companion-animals self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], {
    env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_SECRET_KEY_FILE: KEYRING },
    stdio: process.env.LGERP_TEST_VERBOSE ? 'inherit' : 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const PU = (p, b) => api('PUT', p, b, tok);
  const tdb = quietPool({ connectionString: testUrl.toString() });

  try {
    const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property WHERE formatted_address IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0];
    const cust = (await tdb.query(`SELECT id, full_name FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
    ok('There is a property and a customer to work against', !!prop && !!cust);

    // =======================================================================
    section('1. The register a council starts from, and what ships with it');
    // =======================================================================
    /* THE DECLARATION THAT WAS ALREADY THERE CARRIES FORWARD. The old register
       was a property-linked note; from this delivery a declaration is about an
       ANIMAL, and the migration gives every row that was there one. A council
       upgrading must not lose a dangerous dog. */
    const carried = (await tdb.query(
      `SELECT a.animal_number, a.name, a.microchip_number, d.stage, d.declaration_type
         FROM property.dangerous_dog d JOIN property.animal a ON a.id = d.animal_id
        WHERE a.name = 'Rex'`)).rows[0];
    ok('The declaration that was already in the register carries forward onto an animal, so nobody loses a dangerous dog on upgrade',
      !!carried && carried.stage === 'declared' && carried.microchip_number === '956000012345678',
      carried ? `${carried.animal_number} ${carried.name}, ${carried.declaration_type}` : 'not carried');

    const cats = (await G('/api/companion-animals/categories')).body || [];
    ok('The registration categories the Regulation distinguishes all ship', cats.length >= 10, `${cats.length} categories`);
    ok('…including the two that are NIL, because a working dog on rural land and an assistance animal are exempt under the Act',
      cats.filter((c) => ['working_dog', 'assistance'].includes(c.code)).length === 2
      && cats.filter((c) => ['working_dog', 'assistance'].includes(c.code)).every((c) => c.why),
      cats.filter((c) => c.why).map((c) => c.code).join(', '));
    ok('…and each one points at a fee rather than carrying a number of its own',
      cats.every((c) => !!c.feeId), cats.filter((c) => !c.feeId).map((c) => c.code).join(', ') || 'all priced to a fee');
    /* A NIL FIGURE IS "PRICED". The distinction a product usually loses: "set to
       nothing on purpose" against "nobody has got to it". */
    ok('A nil figure counts as set, so an exempt category is not reported for ever as unfinished set-up',
      cats.filter((c) => c.code === 'working_dog')[0]?.priced === true
      && Number(cats.filter((c) => c.code === 'working_dog')[0]?.amount) === 0);

    const settings = (await G('/api/companion-animals/settings')).body;
    ok('The pound’s clock starts at the statutory figures: seven days unidentified, fourteen identified',
      settings?.holdingDaysUnidentified === 7 && settings?.holdingDaysIdentified === 14,
      `${settings?.holdingDaysUnidentified} / ${settings?.holdingDaysIdentified}`);

    // =======================================================================
    section('2. Identification and registration are two different facts');
    // =======================================================================
    const made = await P('/api/companion-animals', {
      species: 'dog', name: 'Pepper Two', breed: 'Kelpie', colour: 'Black', sex: 'female',
      microchipNumber: '956 000 055 5666', microchipImplantedDate: '2024-02-01',
      microchipImplanter: 'Armidale Vet', customerId: cust.id, propertyId: prop.id,
    });
    ok('An animal is added with its microchip number', made.status < 300 && !!made.body?.animalNumber,
      `${made.body?.animalNumber}`);
    const dogId = made.body.id;
    const held = (await tdb.query(`SELECT microchip_number FROM property.animal WHERE id=$1`, [dogId])).rows[0];
    ok('…with the chip held normalised, so "956 000 055 5666" and "9560000555666" are one animal',
      held.microchip_number === '9560000555666', held.microchip_number);
    const one = (await G(`/api/companion-animals/${dogId}`)).body;
    ok('…and it is IDENTIFIED and NOT REGISTERED, which is the commonest state a ranger meets',
      !!one?.microchipNumber && (one.registrations || []).length === 0);
    ok('…and the history says what was done rather than only that a row was created',
      (one.events || []).some((e) => e.kind === 'identified'),
      (one.events || []).map((e) => e.kind).join(', '));

    const nameless = await P('/api/companion-animals', { species: 'cat' });
    ok('An animal with neither a name nor a microchip number is refused: one of the two is how anybody finds it again',
      nameless.status >= 400 && says(nameless, /either a name or a microchip/i));

    const dupe = await P('/api/companion-animals', { species: 'dog', name: 'Imposter', microchipNumber: '9560000555666' });
    ok('A second animal carrying the same microchip number is refused, and the refusal NAMES the animal that has it',
      dupe.status >= 400 && says(dupe, /already on the register against CA/i),
      String(dupe.body?.message || '').slice(0, 110));

    const unreg = (await G('/api/companion-animals?unregistered=true')).body || [];
    ok('The register can list the animals with no lifetime registration, which is the list a council works through',
      unreg.some((a) => a.id === dogId), `${unreg.length} unregistered`);

    // =======================================================================
    section('3. The category decides the fee, and two categories are nil');
    // =======================================================================
    const qDesexed = await G(`/api/companion-animals/quote?animalId=${dogId}&categoryCode=desexed`);
    ok('A desexed fee on an animal that is NOT desexed is refused, which is the error that quietly costs the Companion Animals Fund money',
      qDesexed.status >= 400 && says(qDesexed, /not recorded as desexed/i),
      String(qDesexed.body?.message || '').slice(0, 100));
    const qEntire = await G(`/api/companion-animals/quote?animalId=${dogId}&categoryCode=entire`);
    ok('…and the not-desexed figure is quoted instead', qEntire.status < 300 && Number(qEntire.body?.amount) > 0,
      `$${qEntire.body?.amount}`);
    const qWorking = await G(`/api/companion-animals/quote?animalId=${dogId}&categoryCode=working_dog`);
    ok('A working dog on rural land quotes NIL, and says why rather than looking like a figure nobody set',
      qWorking.status < 300 && Number(qWorking.body?.amount) === 0 && /[Ee]xempt/.test(String(qWorking.body?.why || '')),
      String(qWorking.body?.why || '').slice(0, 80));
    const qCatPermit = await G(`/api/companion-animals/quote?animalId=${dogId}&categoryCode=cat_not_desexed`);
    ok('A cat’s annual permit cannot be quoted for a dog', qCatPermit.status >= 400 && says(qCatPermit, /applies to a cat/i));

    // =======================================================================
    section('4. Registering one, and what being registered then forbids');
    // =======================================================================
    const reg = await P(`/api/companion-animals/${dogId}/register`, { categoryCode: 'entire' });
    ok('An animal is registered for life and the money is raised as a charge', reg.status < 300 && !!reg.body?.chargeNumber,
      `${reg.body?.chargeNumber} for $${reg.body?.amount}`);
    ok('…and the response says the Companion Animals Register still needs it, because this product does not send it',
      reg.body?.carLodgementNeeded === true);
    const charge = (await tdb.query(
      `SELECT amount, balance, module_code FROM property.fee_charge
        WHERE module_code='animals' AND source_record_id=$1`, [dogId])).rows[0];
    ok('…and the charge is against the animals module, so finance sees what it was for',
      !!charge && Number(charge.balance) > 0, `$${charge?.balance} outstanding`);
    const twice = await P(`/api/companion-animals/${dogId}/register`, { categoryCode: 'entire' });
    ok('A SECOND lifetime registration is refused, because that is a council charging twice for something taken once',
      twice.status >= 400 && says(twice, /registered ONCE|has held a lifetime registration/i),
      String(twice.body?.message || '').slice(0, 110));

    /* AN EXEMPT REGISTRATION RAISES NO CHARGE AT ALL. A $0 charge on a farmer's
       account is a line somebody rings about, and an exemption the council can
       show is worth more than a receipt for nothing. */
    const farmDog = await P('/api/companion-animals', {
      species: 'dog', name: 'Bluey', breed: 'Cattle dog', microchipNumber: '956000077778888',
      isWorkingDog: true, customerId: cust.id,
    });
    const farmReg = await P(`/api/companion-animals/${farmDog.body.id}/register`, { categoryCode: 'working_dog' });
    ok('A working dog is registered with NO FEE and NO CHARGE at all, rather than a charge for nothing',
      farmReg.status < 300 && farmReg.body?.isExempt === true
      && Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.fee_charge WHERE source_record_id=$1`, [farmDog.body.id])).rows[0].n) === 0);
    ok('…and the history says it was exempt rather than leaving a nil figure unexplained',
      ((await G(`/api/companion-animals/${farmDog.body.id}`)).body?.events || [])
        .some((e) => e.kind === 'registered' && /exempt|no fee/i.test(e.detail || '')));

    // =======================================================================
    section('5. The annual permit, which is the only thing that expires');
    // =======================================================================
    const cat = await P('/api/companion-animals', {
      species: 'cat', name: 'Tabby Test', colour: 'Tabby', microchipNumber: '956000099990000',
      customerId: cust.id, propertyId: prop.id,
    });
    await P(`/api/companion-animals/${cat.body.id}/register`, { categoryCode: 'entire' });
    const permit = await P(`/api/companion-animals/${cat.body.id}/register`, { categoryCode: 'cat_not_desexed' });
    ok('A cat that is not desexed gets an annual permit on top of its lifetime registration',
      permit.status < 300 && !!permit.body?.expiresOn, `expires ${permit.body?.expiresOn}`);
    const permitTwice = await P(`/api/companion-animals/${cat.body.id}/register`, { categoryCode: 'cat_not_desexed' });
    ok('…and a second live permit is refused rather than sold', permitTwice.status >= 400 && says(permitTwice, /already holds an annual permit/i));
    const permitRow = (await tdb.query(
      `SELECT id, expires_on FROM property.animal_registration
        WHERE animal_id=$1 AND kind='annual_permit' AND status='active'`, [cat.body.id])).rows[0];
    /* THE RENEWAL STARTS WHERE THE OLD TERM ENDED, not today, so a resident who
       renews a fortnight late does not get a fortnight free. Proved by pushing
       the expiry into the future and renewing early. */
    await tdb.query(`UPDATE property.animal_registration SET expires_on = current_date + 20 WHERE id=$1`, [permitRow.id]);
    const renewed = await P(`/api/companion-animals/registrations/${permitRow.id}/renew`, {});
    const newRow = (await tdb.query(
      `SELECT starts_on, expires_on FROM property.animal_registration
        WHERE animal_id=$1 AND kind='annual_permit' AND status='active'`, [cat.body.id])).rows[0];
    const oldTermEnd = ymd(Date.now() + 20 * DAY);
    const startsAtOldEnd = ymd(newRow.starts_on) === oldTermEnd;
    ok('Renewing early starts the new term where the old one ENDED, so nobody loses the days they paid for',
      renewed.status < 300 && startsAtOldEnd,
      `new term from ${ymd(newRow.starts_on)}, old one ended ${oldTermEnd}`);
    const supers = (await tdb.query(
      `SELECT count(*)::int AS n FROM property.animal_registration
        WHERE animal_id=$1 AND kind='annual_permit' AND status='superseded'`, [cat.body.id])).rows[0];
    ok('…and the old term is kept as superseded rather than edited, so the council can show what was held when',
      Number(supers.n) === 1);
    const noRenewLifetime = await P(`/api/companion-animals/registrations/${(await tdb.query(
      `SELECT id FROM property.animal_registration WHERE animal_id=$1 AND kind='lifetime'`, [cat.body.id])).rows[0].id}/renew`, {});
    ok('A LIFETIME registration cannot be renewed, because it does not expire',
      noRenewLifetime.status >= 400 && says(noRenewLifetime, /not renewed|does not expire|only an annual permit/i));
    const due = (await G('/api/companion-animals/renewals-due')).body || [];
    ok('The permits coming due are listed for a reminder somebody actually sends', Array.isArray(due), `${due.length} due`);

    // =======================================================================
    section('6. A declaration is a process, and the objection period is real');
    // =======================================================================
    const biter = await P('/api/companion-animals', {
      species: 'dog', name: 'Nipper', breed: 'Bull terrier', microchipNumber: '956000012120000',
      customerId: cust.id, propertyId: prop.id,
    });
    const noGrounds = await P(`/api/companion-animals/${biter.body.id}/intention`, { declarationType: 'dangerous' });
    ok('A notice of intention with no grounds is refused: the grounds are what the owner objects to and what a court asks for',
      noGrounds.status >= 400 && says(noGrounds, /Give the grounds/i));
    const intention = await P(`/api/companion-animals/${biter.body.id}/intention`, {
      declarationType: 'dangerous', grounds: 'Attacked a person in Rusden St on the 12th; two previous roaming reports.',
    });
    ok('A notice of intention is served and gives the owner a period to object',
      intention.status < 300 && !!intention.body?.objectionClosesOn, `objections close ${intention.body?.objectionClosesOn}`);
    const declId = intention.body.id;
    const early = await P(`/api/companion-animals/declarations/${declId}/declare`, {});
    ok('DECLARING BEFORE THE OBJECTION PERIOD CLOSES IS REFUSED, because such a declaration is set aside on appeal with costs',
      early.status >= 400 && says(early, /before the objection period|set aside on appeal/i),
      String(early.body?.message || '').slice(0, 110));
    const objection = await P(`/api/companion-animals/declarations/${declId}/objection`, {
      detail: 'The owner says the dog was provoked and was inside its own yard.',
    });
    ok('An objection is recorded against the notice, because the council has to consider it', objection.status < 300);
    /* Close the period the way time would. */
    await tdb.query(`UPDATE property.dangerous_dog SET objection_closes_on = current_date - 1 WHERE id=$1`, [declId]);
    const declared = await P(`/api/companion-animals/declarations/${declId}/declare`, {});
    ok('…and once the period has closed the declaration is made, with the controls starting from it',
      declared.status < 300 && !!declared.body?.desexingRequiredBy, JSON.stringify(declared.body));
    ok('…and the response says a declared dog needs an annual permit, which is a separate act and a separate fee',
      declared.body?.annualPermitRequired === true);
    const catDog = await P('/api/companion-animals', { species: 'cat', name: 'Not A Dog', microchipNumber: '956000044440000' });
    const catIntent = await P(`/api/companion-animals/${catDog.body.id}/intention`, { declarationType: 'dangerous', grounds: 'x' });
    ok('A CAT cannot be declared dangerous: the declaration is about a dog', catIntent.status >= 400 && says(catIntent, /about a DOG/i));

    const controls = await P(`/api/companion-animals/declarations/${declId}/controls`, {
      enclosureCompliant: false, enclosureInspectedOn: new Date().toISOString().slice(0, 10),
    });
    ok('An officer records what they found on site, and a failed enclosure is recorded as failed', controls.status < 300);
    const declList = (await G('/api/companion-animals/declarations?stage=declared')).body || [];
    ok('…and the declarations register shows the dog with its enclosure outstanding',
      declList.some((d) => d.animalId === biter.body.id && d.enclosureCompliant === false));

    const noWhy = await P(`/api/companion-animals/declarations/${declId}/revoke`, {});
    ok('Revoking with no reason is refused: a dog that stops being dangerous on paper with nothing said is what a bitten neighbour asks about',
      noWhy.status >= 400 && says(noWhy, /Say why/i));

    // =======================================================================
    section('7. The pound, and the clock the Act sets');
    // =======================================================================
    const stray = await P('/api/companion-animals/impounds', {
      species: 'dog', breed: 'Mixed', colour: 'Brown', reason: 'roaming',
      seizedFrom: 'Beardy St', description: 'No collar, thin',
    });
    ok('An animal nobody can identify is impounded for SEVEN days, and the response says which clock it is on and why',
      stray.status < 300 && stray.body?.holdingDays === 7 && /cannot be identified/i.test(String(stray.body?.holdingNote || '')),
      String(stray.body?.holdingNote || '').slice(0, 110));
    const strayId = stray.body.id;
    const tooSoon = await P(`/api/companion-animals/impounds/${strayId}/outcome`, { outcome: 'rehomed', detail: 'to a family' });
    ok('REHOMING IT BEFORE THE PERIOD RUNS OUT IS REFUSED, because that is the time the Act gives its owner to claim it',
      tooSoon.status >= 400 && says(tooSoon, /held until|period the Companion Animals Act gives/i),
      String(tooSoon.body?.message || '').slice(0, 120));
    const noAuth = await P(`/api/companion-animals/impounds/${strayId}/outcome`, { outcome: 'euthanased', euthanasiaReason: 'suffering' });
    ok('…and euthanasing it with nobody named as having authorised it is refused, whatever the reason',
      noAuth.status >= 400 && says(noAuth, /Name who authorised/i));
    const vetPath = await P(`/api/companion-animals/impounds/${strayId}/outcome`, {
      outcome: 'euthanased', euthanasiaReason: 'Untreatable injuries from a vehicle; suffering.',
      euthanasiaAuthorisedBy: 'A. Ranger, authorised officer', euthanasiaMethod: 'By a veterinary surgeon',
      vetName: 'Dr K. Shah', vetAdvice: 'Advised immediate euthanasia; injuries not survivable.',
    });
    ok('…but euthanasia ON VETERINARY ADVICE is allowed inside the period, which is the Act’s own exception and needs the vet named',
      vetPath.status < 300, `status ${vetPath.status} ${String(vetPath.text).slice(0, 110)}`);

    /* THE SCAN IS WHAT IDENTIFIES IT, and identification LENGTHENS the clock. */
    const known = await P('/api/companion-animals/impounds', {
      species: 'dog', reason: 'roaming', microchipScanned: '9560000555666', seizedFrom: 'Marsh St',
    });
    ok('A scanned chip that is already on the register finds the owner at the pound door, with nobody typing a name',
      known.status < 300 && known.body?.animalId === dogId && known.body?.isIdentified === true);
    ok('…and the holding period is FOURTEEN days, because an owner who can be told has to be given the chance to claim it',
      known.body?.holdingDays === 14, `${known.body?.holdingDays} days`);

    const mystery = await P('/api/companion-animals/impounds', {
      species: 'cat', reason: 'roaming', colour: 'Grey', seizedFrom: 'Dangar St',
    });
    const beforeUntil = (await tdb.query(`SELECT holding_until FROM property.animal_impound WHERE id=$1`, [mystery.body.id])).rows[0];
    const ident = await P(`/api/companion-animals/impounds/${mystery.body.id}/identify`, { microchipScanned: '956000099990000' });
    ok('An animal identified AFTER it arrives has its holding period LENGTHENED, which is the defect that destroys an animal on day eight',
      ident.status < 300 && ident.body?.holdingDays === 14
      && ymd(ident.body?.holdingUntil) > ymd(beforeUntil.holding_until),
      `${ymd(beforeUntil.holding_until)} became ${ymd(ident.body?.holdingUntil)}`);
    const noMatch = await P(`/api/companion-animals/impounds/${known.body.id}/identify`, { microchipScanned: '000000000000000' });
    ok('…and a chip that is on no animal cannot identify one, rather than silently attaching nothing',
      noMatch.status >= 400 && says(noMatch, /add it first|microchip number that is on it/i));

    const notified = await P(`/api/companion-animals/impounds/${known.body.id}/notify`, { method: 'Telephoned the owner' });
    ok('Telling the owner their animal is here is recorded, because that date is what the period runs from where nobody was found at the seizure',
      notified.status < 300);
    const noMethod = await P(`/api/companion-animals/impounds/${mystery.body.id}/notify`, {});
    ok('…and it cannot be recorded without saying how they were told', noMethod.status >= 400 && says(noMethod, /Say how the owner was told/i));

    const quote = (await G(`/api/companion-animals/impounds/${known.body.id}/reclaim-quote`)).body;
    ok('The pound quotes the release fee and the days held, rather than a figure somebody types',
      Number(quote?.total) > 0 && quote.lines.length >= 2, `$${quote?.total} over ${quote?.days} day(s)`);
    const reclaimed = await P(`/api/companion-animals/impounds/${known.body.id}/reclaim`, { releasedTo: cust.full_name });
    ok('…and releasing it to its owner raises what the pound is owed as charges through the one ledger',
      reclaimed.status < 300 && Number(reclaimed.body?.charged) > 0, `$${reclaimed.body?.charged}`);
    const reclaimTwice = await P(`/api/companion-animals/impounds/${known.body.id}/reclaim`, { releasedTo: 'again' });
    ok('…and it is not released twice', reclaimTwice.status >= 400 && says(reclaimTwice, /already reclaimed/i));

    /* THE ANIMAL FOLLOWS THE OUTCOME. A register that left a rehomed or
       destroyed animal `active` would go on sending renewal reminders about it. */
    await tdb.query(`UPDATE property.animal_impound SET holding_until = current_date - 1 WHERE id=$1`, [mystery.body.id]);
    const rehomed = await P(`/api/companion-animals/impounds/${mystery.body.id}/outcome`, {
      outcome: 'rehomed', releasedTo: 'A new family in Armidale', detail: 'Rehomed after the holding period.',
    });
    const afterRehome = (await tdb.query(`SELECT status FROM property.animal WHERE id=$1`, [cat.body.id])).rows[0];
    ok('Once the period has run out the animal can be rehomed, and the ANIMAL’s own status follows it',
      rehomed.status < 300 && afterRehome.status === 'rehomed', `animal is ${afterRehome.status}`);
    const permitAfter = (await tdb.query(
      `SELECT status FROM property.animal_registration
        WHERE animal_id=$1 AND kind='annual_permit' ORDER BY starts_on DESC LIMIT 1`, [cat.body.id])).rows[0];
    ok('…and its annual permit stops, so the council is not reminding somebody to renew a permit for an animal it rehomed',
      permitAfter.status === 'expired', permitAfter.status);

    // =======================================================================
    section('8. Attacks, which is where a declaration comes from');
    // =======================================================================
    const noVictim = await P('/api/companion-animals/incidents', {
      kind: 'attack_person', description: 'A dog bit somebody in the street.',
    });
    ok('An attack on a person with nobody named is refused: a report with no victim cannot be acted on and cannot support a declaration',
      noVictim.status >= 400 && says(noVictim, /needs the person named/i));
    /* THE ANIMAL IS OPTIONAL, AND THAT IS THE POINT. The commonest report a
       council takes is about a dog nobody can identify. */
    const unknownDog = await P('/api/companion-animals/incidents', {
      kind: 'attack_person', victimName: 'A passer-by', injuries: 'Puncture wounds to the left calf',
      medicalTreatment: 'Attended the hospital', animalDescribed: 'A large brown dog, no collar',
      ownerDescribed: 'Came out of the house on the corner', locationText: 'Rusden St',
      description: 'The dog came through an open gate and bit the complainant as they walked past.',
    });
    ok('A report about a dog NOBODY CAN IDENTIFY is taken, which is the report that matters most and the one a strict register could not hold',
      unknownDog.status < 300 && !!unknownDog.body?.id);
    const incidents = (await G('/api/companion-animals/incidents?open=true')).body || [];
    ok('…and it is on the open list with the dog as described rather than as a blank',
      incidents.some((i) => i.id === unknownDog.body.id && !i.animalNumber && /brown dog/.test(i.animalDescribed || '')));
    const olg = await P(`/api/companion-animals/incidents/${unknownDog.body.id}/olg-report`, { reference: 'OLG-TEST-1' });
    ok('Reporting an attack to the Office of Local Government is RECORDED, and the response says this product does not transmit',
      olg.status < 300 && /does not transmit/i.test(JSON.stringify(olg.body)), JSON.stringify(olg.body));
    const closeNoDetail = await P(`/api/companion-animals/incidents/${unknownDog.body.id}/close`, { outcome: 'no_action' });
    ok('"No action" with no reason is refused, because it is the entry the complainant asks about',
      closeNoDetail.status >= 400 && says(closeNoDetail, /in a sentence|No action/i));
    const closed = await P(`/api/companion-animals/incidents/${unknownDog.body.id}/close`, {
      outcome: 'no_action', detail: 'The dog could not be identified after three visits and door knocking.',
    });
    ok('…and with one the report is closed with what was done on the record', closed.status < 300);

    // =======================================================================
    section('9. Keeping the register, declaring, and seizing are three authorities');
    // =======================================================================
    /* A counter officer registers dogs all day. They do not declare one
       dangerous and they do not take somebody's animal. Proved against a real
       role rather than read off a screen. */
    const role = (await tdb.query(
      `INSERT INTO platform.app_role (code, name, description, permissions)
       VALUES ('test_animal_counter','Counter officer (test)','Keeps the register and nothing else.',
               ARRAY['animals.view','animals.edit'])
       ON CONFLICT (code) DO UPDATE SET permissions = EXCLUDED.permissions
       RETURNING id`)).rows[0];
    await P('/api/users', { username: 'counterperson', displayName: 'Counter Officer', password: 'Thistle-Harbour-77', roleId: role.id });
    const first = (await api('POST', '/api/auth/login', { username: 'counterperson', password: 'Thistle-Harbour-77' })).body?.token;
    await api('POST', '/api/auth/change-password', { oldPassword: 'Thistle-Harbour-77', newPassword: 'Quarry-Lantern-41' }, first);
    const ctok = (await api('POST', '/api/auth/login', { username: 'counterperson', password: 'Quarry-Lantern-41' })).body?.token;
    const theirs = await api('POST', '/api/companion-animals', {
      species: 'dog', name: 'Counter Dog', microchipNumber: '956000066660000',
    }, ctok);
    /* THE POSITIVE ASSERTION IS WHY THIS SECTION IS TRUSTWORTHY. Without it, a
       role created with no permissions at all would make every refusal below
       pass for the wrong reason. */
    ok('A counter officer can add an animal to the register, which is the job', theirs.status < 300, `status ${theirs.status}`);
    const theirIntention = await api('POST', `/api/companion-animals/${theirs.body?.id}/intention`,
      { declarationType: 'dangerous', grounds: 'because' }, ctok);
    ok('…and cannot start a dangerous dog declaration, which has an appeal to the Local Court attached',
      theirIntention.status === 403, `status ${theirIntention.status}`);
    const theirSeizure = await api('POST', '/api/companion-animals/impounds', { species: 'dog', reason: 'roaming' }, ctok);
    ok('…and cannot seize an animal, because deciding its outcome includes destroying it',
      theirSeizure.status === 403, `status ${theirSeizure.status}`);
    const theirSettings = await api('PUT', '/api/companion-animals/settings', { holdingDaysIdentified: 20 }, ctok);
    ok('…and cannot change the holding periods the Act puts a floor under', theirSettings.status === 403, `status ${theirSettings.status}`);

    // =======================================================================
    section('10. The holding period has a floor the council cannot go under');
    // =======================================================================
    const short7 = await PU('/api/companion-animals/settings', { holdingDaysUnidentified: 3 });
    ok('A council cannot hold an unidentified animal for fewer than the seven days the Act gives',
      short7.status >= 400 && says(short7, /at least 7 days/i), String(short7.body?.message || '').slice(0, 100));
    const short14 = await PU('/api/companion-animals/settings', { holdingDaysIdentified: 10 });
    ok('…nor an identified one for fewer than fourteen, because its owner can be told it is here',
      short14.status >= 400 && says(short14, /at least 14 days/i));
    const longer = await PU('/api/companion-animals/settings', { holdingDaysIdentified: 21, poundName: 'Test Pound' });
    ok('…but it may hold one for LONGER, which is its own decision', longer.status < 300 && longer.body?.holdingDaysIdentified === 21);
    ok('…and the save answers with the value it wrote rather than the one from before it',
      longer.body?.poundName === 'Test Pound', longer.body?.poundName);
    /* The reminder window is the one setting where "not given" and "set to
       nothing" differ, so saving some other field must not turn it off. */
    const stillSet = (await G('/api/companion-animals/settings')).body;
    ok('Saving some other setting does not quietly turn the renewal reminders off',
      Number(stillSet?.renewalReminderDays) > 0, `reminder window ${stillSet?.renewalReminderDays}`);
    await PU('/api/companion-animals/settings', { holdingDaysIdentified: 14 });

    // =======================================================================
    section('11. The dashboard, and the figures the annual return is built from');
    // =======================================================================
    const summary = (await G('/api/companion-animals/summary')).body;
    ok('The dashboard counts the register, the pound and the declarations',
      summary && summary.active !== undefined && summary.inPound !== undefined && summary.declared !== undefined,
      JSON.stringify(summary).slice(0, 140));
    ok('…and counts the animals that are NOT identified and NOT registered separately, because they are different obligations',
      summary.notIdentified !== undefined && summary.notRegistered !== undefined,
      `${summary.notIdentified} not identified, ${summary.notRegistered} not registered`);
    const ret = (await G('/api/companion-animals/annual-return')).body;
    ok('The annual return counts registrations, declarations, attacks and every pound outcome for the year',
      ret?.registrations && ret?.declarations && ret?.incidents && ret?.pound,
      `${ret?.pound?.seized} seized, ${ret?.pound?.euthanased} euthanased`);
    ok('…and says in the response itself that it is prepared and not lodged, so a figure cannot travel without its caveat',
      /not lodged|does not transmit/i.test(String(ret?.lodgement || '')), String(ret?.lodgement || '').slice(0, 90));

    // =======================================================================
    section('12. The property action menu, writing the SAME register');
    // =======================================================================
    /* It has been on the property file since migration 0173 and it stays there,
       because an officer looking at a house expects to find it there. What
       changed is that it now writes the real register rather than a table of
       its own, so the screen and the module cannot give two answers to "is
       there a dangerous dog at this address". */
    let r = await G(`/api/animals/dogs?propertyId=${(await tdb.query(
      `SELECT property_id FROM property.dangerous_dog WHERE property_id IS NOT NULL LIMIT 1`)).rows[0].property_id}`);
    ok('The declaration that shipped with the demonstration data loads for its property',
      r.status === 200 && (r.body || []).some((d) => d.dogName === 'Rex'), JSON.stringify(r.body?.[0]?.dogName));
    r = await P('/api/animals/dogs', {
      propertyId: prop.id, isDangerous: true, dogName: 'Bruno', breed: 'Rottweiler', colour: 'Black & tan',
      microchipNumber: '956000098765432', registrationTag: 'DD-0099', declarationType: 'dangerous',
    });
    ok('A declaration added from a property file is created', r.status < 300 && !!r.body?.id, `status ${r.status}`);
    const dogRecId = r.body.id;
    ok('…AND IT CREATED AN ANIMAL ON THE REAL REGISTER, so the two screens cannot disagree',
      !!r.body?.animalId
      && (await tdb.query(`SELECT microchip_number FROM property.animal WHERE id=$1`, [r.body.animalId]))
          .rows[0].microchip_number === '956000098765432');
    r = await G(`/api/animals/dogs?propertyId=${prop.id}`);
    ok('…and it appears at the property', (r.body || []).some((d) => d.id === dogRecId && d.dogName === 'Bruno'));
    r = await G(`/api/animals/dogs/count?propertyId=${prop.id}`);
    ok('…and the property reports a declared dangerous dog count', Number(r.body) >= 1, `count ${r.body}`);
    /* THE COUNT IS OF DECLARED DOGS AND NOT OF OPEN NOTICES. A notice of
       intention is an active row with is_dangerous true, and counting it here
       would put a warning on a property file about a dog that has not been
       declared and may never be, while its owner still has days to object. */
    const beforeIntent = Number((await G(`/api/animals/dogs/count?propertyId=${prop.id}`)).body);
    const pending = await P('/api/companion-animals', {
      species: 'dog', name: 'Pending', microchipNumber: '956000013130000', propertyId: prop.id, customerId: cust.id,
    });
    await P(`/api/companion-animals/${pending.body.id}/intention`, {
      declarationType: 'dangerous', grounds: 'One report of rushing a cyclist; being investigated.',
    });
    const afterIntent = Number((await G(`/api/animals/dogs/count?propertyId=${prop.id}`)).body);
    ok('…and a NOTICE OF INTENTION does not count as a declared dog, so no warning appears on a property file while the owner can still object',
      afterIntent === beforeIntent, `${beforeIntent} before, ${afterIntent} after`);
    r = await P('/api/animals/dogs', { isDangerous: true, dogName: 'No Property' });
    ok('A declaration from the property menu still requires a property', r.status >= 400);
    r = await G(`/api/animals/dogs/${dogRecId}`);
    ok('A single declaration loads with its property address', r.status === 200 && r.body.dogName === 'Bruno' && r.body.propertyAddress);
    r = await P('/api/animals/dogs', { id: dogRecId, propertyId: prop.id, isDangerous: true, dogName: 'Bruno', declarationType: 'menacing', registrationTag: 'DD-0099-A' });
    ok('It can be edited', r.status < 300 && (await G(`/api/animals/dogs/${dogRecId}`)).body.declarationType === 'menacing');
    ok('Delete the declaration', (await P(`/api/animals/dogs/${dogRecId}/delete`, {})).status < 300);
    ok('…and it is gone', !((await G(`/api/animals/dogs?propertyId=${prop.id}`)).body || []).some((d) => d.id === dogRecId));
    /* THE ANIMAL SURVIVES THE DECLARATION BEING DELETED, which is right: the
       dog exists whether or not the council declared it. */
    ok('…but the ANIMAL it created is still on the register, because a dog exists whether or not the council declared it',
      Number((await tdb.query(
        `SELECT count(*)::int AS n FROM property.animal WHERE microchip_number='956000098765432'`)).rows[0].n) === 1);

    section('13. And the property panels the old suite proved');
    r = await G(`/api/sr/requests?propertyId=${prop.id}`);
    ok('Service requests list for a property (array)', r.status === 200 && Array.isArray(r.body));
    r = await G(`/api/waste/bookings?propertyId=${prop.id}`);
    ok('Waste bookings list for a property (array)', r.status === 200 && Array.isArray(r.body));

    // =======================================================================
    section('14. Nothing here is readable by a resident, or by nobody');
    // =======================================================================
    ok('The declaration register requires authentication', (await api('GET', `/api/animals/dogs?propertyId=${prop.id}`)).status === 401);
    ok('Creating one requires authentication', (await api('POST', '/api/animals/dogs', { propertyId: prop.id, dogName: 'X' })).status === 401);
    ok('The animal register requires authentication', (await api('GET', '/api/companion-animals')).status === 401);
    ok('So does the pound', (await api('GET', '/api/companion-animals/impounds')).status === 401);

    // =======================================================================
    section('15. An owner sees their own animals, and nobody else’s');
    // =======================================================================
    const reg1 = await api('POST', '/api/portal/register', {
      email: 'petowner@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Pat', lastName: 'Owner',
    });
    const ptok = reg1.body?.token; const pcust = reg1.body?.account?.customerId;
    const reg2 = await api('POST', '/api/portal/register', {
      email: 'nopets@example.com', password: 'tin-roof-lorikeet-9', firstName: 'Noel', lastName: 'Nopets',
    });
    const ptok2 = reg2.body?.token;
    const mine = await P('/api/companion-animals', {
      species: 'dog', name: 'Mine', breed: 'Labrador', microchipNumber: '956000055550000',
      customerId: pcust, propertyId: prop.id, isDesexed: true, desexedDate: '2024-01-01',
    });
    await P(`/api/companion-animals/${mine.body.id}/register`, { categoryCode: 'desexed' });
    const myList = (await api('GET', '/api/portal/animals', null, ptok)).body || [];
    ok('An owner sees their own animal, with whether it is identified and whether it is registered as two separate facts',
      myList.length === 1 && myList[0].microchipNumber === '956000055550000' && myList[0].isRegistered === true,
      JSON.stringify(myList).slice(0, 150));
    const theirList = (await api('GET', '/api/portal/animals', null, ptok2)).body || [];
    ok('…and another resident sees none of it', theirList.length === 0, `${theirList.length} returned`);
    const theirRead = await api('GET', `/api/portal/animals/${mine.body.id}`, null, ptok2);
    ok('…and cannot read it by naming it either', theirRead.status >= 400, `status ${theirRead.status}`);
    const myRead = (await api('GET', `/api/portal/animals/${mine.body.id}`, null, ptok)).body;
    ok('…while the owner reads the animal, its registration and the council’s wording about the register it does not run',
      myRead?.animalNumber && (myRead.registrations || []).length === 1 && !!myRead.carWording);
    /* THE TWO TABLES THE PORTAL DOES NOT TOUCH. An attack report names an
       injured person, often a child; a pound record is a conversation. */
    const resSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'portal', 'portal.service.ts'), 'utf8');
    const animalBlock = resSrc.slice(resSrc.indexOf('async myAnimals('), resSrc.indexOf('async myInfringements('));
    ok('No resident route reads the incident register, because an attack report names somebody who was hurt',
      !/animal_incident/.test(animalBlock));
    ok('…and none reads the pound, because an animal in a pound is a conversation rather than a row',
      !/animal_impound/.test(animalBlock));
    const myFees = await api('GET', `/api/portal/animals/${mine.body.id}/fees`, null, ptok);
    ok('An owner can see what is owed on their own animal, with the card surcharge shown before any card form',
      myFees.status < 300 && Number(myFees.body?.outstanding) > 0 && myFees.body?.cardSurchargePct !== undefined,
      JSON.stringify(myFees.body).slice(0, 130));
    const partPay = await api('POST', `/api/portal/animals/${mine.body.id}/pay`,
      { amount: 1, cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34' }, ptok);
    ok('A registration is paid in full in the app, and the refusal says what is outstanding',
      partPay.status >= 400 && says(partPay, /paid in full/i), String(partPay.body?.message || '').slice(0, 90));
    const notTheirs = await api('POST', `/api/portal/animals/${mine.body.id}/pay`,
      { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34' }, ptok2);
    ok('…and an id alone is not enough to pay money onto somebody else’s animal', notTheirs.status >= 400, `status ${notTheirs.status}`);
    const paid = await api('POST', `/api/portal/animals/${mine.body.id}/pay`, {
      amount: Number(myFees.body.outstanding), cardNumber: '4242424242424242', cvn: '123',
      expiryMonth: '12', expiryYear: '34', cardHolder: 'Pat Owner',
    }, ptok);
    ok('The owner pays the registration by card and is given a receipt number',
      paid.status < 300 && !!paid.body?.councilReceipt, JSON.stringify(paid.body).slice(0, 140));
    const after = (await api('GET', `/api/portal/animals/${mine.body.id}/fees`, null, ptok)).body;
    ok('…and nothing is left to pay, with the reason being the server’s sentence rather than a blank screen',
      after?.canPay === false && /nothing to pay/i.test(String(after?.whyNot || '')), String(after?.whyNot || ''));
    const ledger = (await tdb.query(
      `SELECT card_last4 AS last4, card_type AS t, status FROM property.payment_transaction
        WHERE module_code='animals' AND source_record_id=$1`, [mine.body.id])).rows[0];
    ok('…and the card itself is not stored: the type and the last four digits are all that is kept',
      ledger?.last4 === '4242' && !!ledger?.t && ledger.status === 'approved', `${ledger?.t} ····${ledger?.last4}`);

    // =======================================================================
    section('16. Nothing reaches the Companion Animals Register from here');
    // =======================================================================
    const regRow = (await tdb.query(
      `SELECT id FROM property.animal_registration WHERE animal_id=$1 AND kind='lifetime'`, [mine.body.id])).rows[0];
    const lodged = await P('/api/companion-animals/car-lodgement', {
      what: 'registration', id: regRow.id, reference: 'CAR-TEST-99',
    });
    ok('A lodgement on the NSW Companion Animals Register is RECORDED with the reference the OLG system gave back',
      lodged.status < 300
      && (await tdb.query(`SELECT car_reference FROM property.animal_registration WHERE id=$1`, [regRow.id]))
          .rows[0].car_reference === 'CAR-TEST-99');
    ok('…and the animal’s history says in so many words that LGERP did not transmit it',
      ((await G(`/api/companion-animals/${mine.body.id}`)).body?.events || [])
        .some((e) => e.kind === 'car_lodged' && /does not transmit/i.test(e.detail || '')));
    const svcSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'animals', 'companion.service.ts'), 'utf8');
    ok('…and the service says the same thing to the next person who reads it',
      /transmits nothing|does not transmit/i.test(svcSrc));
    const badWhat = await P('/api/companion-animals/car-lodgement', { what: 'everything', id: regRow.id });
    ok('…and a lodgement has to say what was lodged', badWhat.status >= 400 && says(badWhat, /registration or a declaration/i));

    // =======================================================================
    section('17. A change of owner, the end of a life, and the Local Court');
    // =======================================================================
    /* THE THREE THINGS THAT HAPPEN TO A REGISTER ENTRY AFTER IT IS MADE, and
       the three that a product usually gets wrong in the same way: by throwing
       away what was true before. A transfer must keep the old owner's name in
       the history, a death must not cancel a registration the council took
       money for, and an appeal must be able to set a declaration aside without
       the council pretending it never declared it. */
    const noOwner = await P(`/api/companion-animals/${biter.body.id}/transfer`, {});
    ok('A transfer with nobody named as the new owner is refused, because an animal with no owner is what an unenforceable notice is made of',
      noOwner.status >= 400 && says(noOwner, /Name the new owner/i));
    const moved = await P(`/api/companion-animals/${biter.body.id}/transfer`, {
      customerId: pcust, detail: 'Sold privately; the new owner lodged the change of details.',
    });
    ok('An animal is transferred to a customer already on the register, and the new owner is taken from the register rather than typed',
      moved.status < 300 && (await tdb.query(`SELECT customer_id FROM property.animal WHERE id=$1`, [biter.body.id]))
        .rows[0].customer_id === pcust);
    ok('…and the response FLAGS that the Companion Animals Register has to be told, because a change of owner is the commonest thing a council forgets',
      moved.body?.carLodgementNeeded === true, JSON.stringify(moved.body));
    const movedEvents = (await G(`/api/companion-animals/${biter.body.id}`)).body?.events || [];
    ok('…and the history names BOTH owners, so the council can say who held it when',
      movedEvents.some((e) => e.kind === 'transferred' && /Pat Owner/.test(e.detail || '')),
      String((movedEvents.find((e) => e.kind === 'transferred') || {}).detail || '').slice(0, 110));
    const movedToNobody = await P(`/api/companion-animals/${biter.body.id}/transfer`, { customerId: '00000000-0000-0000-0000-000000000000' });
    ok('…and a transfer to a customer who is not on the register is refused rather than clearing the owner',
      movedToNobody.status >= 400 && says(movedToNobody, /not on the register/i));

    const died = await P(`/api/companion-animals/${cat.body.id}/deceased`, {
      deceasedDate: new Date().toISOString().slice(0, 10), detail: 'The owner telephoned to say the cat had died.',
    });
    const afterDeath = (await tdb.query(
      `SELECT kind, status FROM property.animal_registration WHERE animal_id=$1 ORDER BY kind`, [cat.body.id])).rows;
    ok('An animal recorded as deceased ends its ANNUAL PERMIT, because that is the obligation that recurs',
      died.status < 300 && afterDeath.some((r) => r.kind === 'annual_permit' && r.status === 'expired'),
      afterDeath.map((r) => `${r.kind}=${r.status}`).join(', '));
    ok('…and does NOT cancel the lifetime registration, because the registration happened and the council took the money for it',
      afterDeath.some((r) => r.kind === 'lifetime' && r.status === 'active'));
    ok('…and the animal itself reads as deceased with the date, rather than disappearing off the register',
      (await G(`/api/companion-animals/${cat.body.id}`)).body?.status === 'deceased');
    const movingTheDead = await P(`/api/companion-animals/${cat.body.id}/transfer`, { toName: 'Somebody else' });
    ok('…and a deceased animal is not transferred, with the refusal saying what the record says',
      movingTheDead.status >= 400 && says(movingTheDead, /recorded as deceased/i),
      String(movingTheDead.body?.message || '').slice(0, 90));

    const badOutcome = await P(`/api/companion-animals/declarations/${declId}/appeal`, { outcome: 'thrown out' });
    ok('An appeal outcome that is not one of the four the Court can reach is refused',
      badOutcome.status >= 400 && says(badOutcome, /upheld, set aside, varied or withdrawn/i));
    const lodgedAppeal = await P(`/api/companion-animals/declarations/${declId}/appeal`, {
      lodgedAt: new Date().toISOString().slice(0, 10),
    });
    ok('An appeal to the Local Court is recorded against the declaration on the day it was lodged',
      lodgedAppeal.status < 300
      && !!(await tdb.query(`SELECT appeal_lodged_at FROM property.dangerous_dog WHERE id=$1`, [declId])).rows[0].appeal_lodged_at);
    const setAside = await P(`/api/companion-animals/declarations/${declId}/appeal`, { outcome: 'set_aside' });
    const dRow = (await tdb.query(`SELECT stage, status FROM property.dangerous_dog WHERE id=$1`, [declId])).rows[0];
    ok('…and a declaration SET ASIDE on appeal stops being a declaration, which is the whole point of the appeal',
      setAside.status < 300 && dRow.stage === 'set_aside' && dRow.status === 'revoked',
      `${dRow.stage} / ${dRow.status}`);
    ok('…and the animal’s own history says what the Court did, because the next officer to open it has to know',
      ((await G(`/api/companion-animals/${biter.body.id}`)).body?.events || [])
        .some((e) => /set aside/i.test(e.detail || '')));
    const goneDeclared = ((await G('/api/companion-animals/declarations?stage=declared')).body || [])
      .some((d) => d.id === declId);
    ok('…and it is off the declared register rather than edited out of existence: the row is still there, at its new stage',
      !goneDeclared
      && ((await G('/api/companion-animals/declarations?stage=set_aside')).body || []).some((d) => d.id === declId));

    // =======================================================================
    section('18. A WA council registers under the Dog Act 1976 and the Cat Act 2011 (WP13.01)');
    // =======================================================================
    let w = await PU('/api/companion-animals/settings', { jurisdiction: 'QLD' });
    ok('A jurisdiction other than NSW or WA is refused', w.status === 400);
    w = await PU('/api/companion-animals/settings', { jurisdiction: 'WA', holdingDaysUnidentified: 3, holdingDaysIdentified: 3 });
    ok('A council switches to the WA Acts, with the WA floor of 3 days in the pound', w.status < 300 && w.body?.jurisdiction === 'WA' && Number(w.body?.holdingDaysUnidentified) === 3, JSON.stringify(w.body).slice(0, 160));
    ok('…and below 3 days is still refused', (await PU('/api/companion-animals/settings', { holdingDaysIdentified: 2 })).status === 400);
    const waCats = (await G('/api/companion-animals/categories')).body || [];
    ok('The categories offered are the WA ones: one year, three years and lifetime', waCats.length > 0 && waCats.every((c) => c.jurisdiction === 'WA') && waCats.some((c) => c.code === 'wa_dog_3y_ster' && c.termYears === 3 && c.priced) && !waCats.some((c) => c.code === 'entire'));
    const waDogR = await P('/api/companion-animals', { species: 'dog', name: 'Bindi', microchipNumber: '985112009900771', customerId: cust.id, isDesexed: true, desexedDate: '2024-03-01' });
    const waDog = waDogR.body?.id;
    ok('A sterilised, microchipped dog is added', !!waDog, JSON.stringify(waDogR.body).slice(0, 200));
    const noChip = (await P('/api/companion-animals', { species: 'dog', name: 'Chipless', customerId: cust.id })).body?.id;
    let wq = await G(`/api/companion-animals/quote?animalId=${noChip}&categoryCode=wa_dog_1y_unster`);
    ok('A dog with no microchip cannot be registered under the Dog Act', wq.status === 400 && says(wq, /microchipped before it is registered/));
    wq = await G(`/api/companion-animals/quote?animalId=${waDog}&categoryCode=entire`);
    ok('A NSW category is refused for a WA council', wq.status === 400 && says(wq, /NSW category/));
    wq = await G(`/api/companion-animals/quote?animalId=${waDog}&categoryCode=wa_dog_1y_unster`);
    ok('A sterilised dog is charged the sterilised fee, not the other', wq.status === 400 && says(wq, /sterilised fee/));
    wq = await G(`/api/companion-animals/quote?animalId=${waDog}&categoryCode=wa_dog_3y_ster&startsOn=2026-11-15`);
    ok('A three year registration from November runs to the 31 October three registration years on', wq.status < 300 && wq.body.expiresOn === '2029-10-31' && Number(wq.body.amount) === 42.5, JSON.stringify(wq.body).slice(0, 200));
    wq = await G(`/api/companion-animals/quote?animalId=${waDog}&categoryCode=wa_dog_1y_ster&startsOn=2026-07-10`);
    ok('A one year registration from 1 June is half price, and runs to the coming 31 October', wq.status < 300 && Number(wq.body.amount) === 10 && wq.body.concession === 'half_year' && wq.body.expiresOn === '2026-10-31', JSON.stringify(wq.body).slice(0, 200));
    wq = await G(`/api/companion-animals/quote?animalId=${waDog}&categoryCode=wa_dog_3y_ster&startsOn=2026-11-15&concession=working_dog`);
    ok('A working dog pays a quarter of the fee', wq.status < 300 && Number(wq.body.amount) === 10.63 && wq.body.concession === 'working_dog', JSON.stringify(wq.body).slice(0, 160));
    const today0 = new Date().toISOString().slice(0, 10);
    const wr = await P(`/api/companion-animals/${waDog}/register`, { categoryCode: 'wa_dog_1y_ster', concession: 'pensioner', startsOn: today0 });
    ok('A pensioner registers their dog for a year at half the fee, and the charge is raised', wr.status < 300 && Number(wr.body.amount) <= 10 && !!wr.body.chargeNumber && wr.body.carLodgementNeeded === false, JSON.stringify(wr.body).slice(0, 200));
    ok('…recorded as a one year term registration to 31 October', (await tdb.query(`SELECT kind, term_years, expires_on::text AS e FROM property.animal_registration WHERE animal_id=$1 AND status='active'`, [waDog])).rows.every((x) => x.kind === 'term' && x.term_years === 1 && /-10-31$/.test(x.e)));
    ok('…and the dog is registered on the register', ((await G(`/api/companion-animals?unregistered=true`)).body || []).every((a) => a.id !== waDog));
    ok('A second registration while that one runs is refused', (await P(`/api/companion-animals/${waDog}/register`, { categoryCode: 'wa_dog_3y_ster' })).status === 409);
    const regId = (await tdb.query(`SELECT id FROM property.animal_registration WHERE animal_id=$1 AND status='active'`, [waDog])).rows[0].id;
    const ren = await P(`/api/companion-animals/registrations/${regId}/renew`, { categoryCode: 'wa_dog_3y_ster' });
    ok('Renewing it starts the day after it ends and runs for the new term', ren.status < 300 && /-10-31$/.test(ren.body.expiresOn) && Number(ren.body.expiresOn.slice(0, 4)) >= Number(today0.slice(0, 4)) + 3, JSON.stringify(ren.body));
    const kitty = (await P('/api/companion-animals', { species: 'cat', name: 'Mochi', microchipNumber: '985112009900772', customerId: cust.id })).body?.id;
    wq = await G(`/api/companion-animals/quote?animalId=${kitty}&categoryCode=wa_cat_life`);
    ok('A cat that is not sterilised is not registered under the Cat Act without a breeder approval or vet certificate', wq.status === 400 && says(wq, /Cat Act 2011 a cat is sterilised/));
    const kr = await P(`/api/companion-animals/${kitty}/register`, { categoryCode: 'wa_cat_life', exemptionReference: 'BRD-2207' });
    ok('…and with the approval recorded, it is registered for life', kr.status < 300 && (await tdb.query(`SELECT exemption_reference FROM property.animal_registration WHERE animal_id=$1`, [kitty])).rows[0]?.exemption_reference === 'BRD-2207');
    /* WP13.09: warnings and history for a person, in one view. */
    const hist = await G(`/api/companion-animals/history?customerId=${cust.id}`);
    ok('A person\'s animals, declarations, incidents and penalty notices are in one view, with the warnings drawn out (WP13.09)', hist.status === 200 && Array.isArray(hist.body?.animals) && hist.body.animals.length >= 1 && Array.isArray(hist.body.warnings) && Array.isArray(hist.body.infringements) && Array.isArray(hist.body.declarations), JSON.stringify(hist.body?.warnings || hist.body).slice(0, 200));
    ok('…and it needs the person or the property', (await G('/api/companion-animals/history')).status === 400);
    /* WP13.08: the owner is reminded before a term registration runs out. */
    const renewedId = (await tdb.query(`SELECT id FROM property.animal_registration WHERE animal_id=$1 AND status='active'`, [waDog])).rows[0].id;
    await tdb.query(`UPDATE property.animal_registration SET expires_on = current_date + 10 WHERE id=$1`, [renewedId]);
    const peekA = await G(`/api/reminders/upcoming?watchKey=animal_registration.expiring&leadDays=30`);
    ok('The owner is reminded before a registration expires: it is on what is coming up for the reminder (WP13.08)', peekA.status === 200 && (peekA.body?.rows || []).some((x) => x.recordId === renewedId), JSON.stringify(peekA.body || {}).slice(0, 200));
    await P('/api/reminders', { key: 'animal_registration.expiring', isEnabled: true, leadDays: 30 });
    const runA = await P('/api/reminders/run');
    ok('…and the sweep sends it to the owner, once, recorded against the registration', runA.status < 300 && Number((await tdb.query(`SELECT count(*) FROM property.due_reminder WHERE watch_key='animal_registration.expiring' AND record_id=$1 AND customer_id=$2`, [renewedId, cust.id])).rows[0].count) === 1, JSON.stringify(runA.body || {}));
    await PU('/api/companion-animals/settings', { jurisdiction: 'NSW', holdingDaysUnidentified: 7, holdingDaysIdentified: 14 });

  } catch (e) {
    console.error('\nA check threw an error:', e && e.stack ? e.stack : e); fail++;
  } finally { try { await tdb.end(); } catch {} }

  console.log(`\n==================================================`);
  console.log(`  COMPANION ANIMALS RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  An animal is identified and registered as two different facts, a declaration is a process, and nothing leaves the pound before the Act says it may.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Animals self-test could not run:', e.message); process.exit(2); });
