/* =============================================================================
 * LGERP — rating-roll MIGRATION loader.
 *
 * Loads a legacy council rating export (see sample-migration/roll.csv) into
 * LGERP: for each assessment it creates the property + address, the owner
 * (customer + owner role), the assessment (category, land value, pensioner
 * rebate) and the OPENING BALANCE brought forward from the old system (recorded
 * as dated arrears). This is the one-time cutover load; the new system then
 * raises the coming year's levy on top.
 *
 * It is a scripted ETL (as real migrations are): fast, set-based, and it
 * disables row triggers during the load so the property→assessment auto-create
 * and per-row audit don't interfere. Everything is tagged with a "MIG" prefix so
 * it's easy to identify.
 *
 * Usage:  DATABASE_URL=…  node db/migrate-roll.js [path/to/roll.csv]
 *   (defaults to ../sample-migration/roll.csv)
 * ===========================================================================*/
const quietPool = require('./quietpool');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');

// map the legacy category names to LGERP rating categories
const CAT_MAP = { Residential: 'Residential', Business: 'Business', Farmland: 'Farmland', Mining: 'Mining', Mixed: 'Mixed Development' };

// ---- tiny CSV parser (quoted fields, commas, doubled quotes) ---------------
function parseCsv(text) {
  const rows = []; let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch === '\r') { /* skip */ }
    else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

async function migrateRoll(poolOrClient, csvPath) {
  const t0 = Date.now();
  const text = fs.readFileSync(csvPath, 'utf8');
  const src = parseCsv(text);
  if (!src.length) throw new Error('The roll file has no rows.');

  const isPool = typeof poolOrClient.connect === 'function' && !poolOrClient.release;
  const c = await (isPool ? poolOrClient.connect() : poolOrClient);
  try {
    await c.query(`SET session_replication_role = replica`);   // no row triggers during bulk load

    // resolve references
    const cats = {};
    for (const r of (await c.query(`SELECT id, name FROM property.rating_category`)).rows) cats[r.name] = r.id;
    const plan = (await c.query(`SELECT id FROM property.instalment_plan WHERE is_default AND is_active LIMIT 1`)).rows[0]?.id || null;
    const rebate = (await c.query(`SELECT id FROM property.rate_rebate ORDER BY 1 LIMIT 1`)).rows[0]?.id || null;
    const cur = (await c.query(`SELECT id, start_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
    const prior = (await c.query(`SELECT id, code, end_date FROM property.financial_year WHERE end_date < $1 ORDER BY end_date DESC LIMIT 1`, [cur.start_date])).rows[0];

    // accumulate rows for bulk insert
    const Cu = { id: [], num: [], kind: [], fn: [], ln: [], bn: [], full: [] };
    const Pr = { id: [], num: [], addr: [] };
    const Ro = { id: [], pid: [], cid: [] };
    const As = { id: [], num: [], pid: [], cid: [], cat: [], lv: [], reb: [], bal: [] };
    const Ar = { id: [], aid: [], amt: [] };

    let idx = 0, unmatchedCat = 0;
    for (const row of src) {
      idx++;
      const catName = CAT_MAP[row.RatingCategory] || row.RatingCategory;
      const catId = cats[catName];
      if (!catId) { unmatchedCat++; continue; }
      const custId = randomUUID(), propId = randomUUID(), asmtId = randomUUID();
      const seq = String(100000 + idx);
      // owner
      const isOrg = (row.OwnerType || '').toLowerCase() === 'organisation';
      let fn = null, ln = null, bn = null, full = row.OwnerName;
      if (isOrg) { bn = row.OwnerName; full = row.OwnerName; }
      else { const m = String(row.OwnerName).split(','); ln = (m[0] || '').trim(); fn = (m[1] || '').trim(); full = fn ? `${fn} ${ln}` : ln; }
      Cu.id.push(custId); Cu.num.push('MIGC' + seq); Cu.kind.push(isOrg ? 'organisation' : 'person'); Cu.fn.push(fn); Cu.ln.push(ln); Cu.bn.push(bn); Cu.full.push(full);
      // property
      Pr.id.push(propId); Pr.num.push('MIGP' + seq); Pr.addr.push(`${row.PropertyAddress}, ${row.Suburb} NSW ${row.Postcode}`);
      // owner role
      Ro.id.push(randomUUID()); Ro.pid.push(propId); Ro.cid.push(custId);
      // assessment
      const arrears = Math.round(Number(row.OpeningArrears || 0) * 100) / 100;
      As.id.push(asmtId); As.num.push(row.AssessmentNo); As.pid.push(propId); As.cid.push(custId); As.cat.push(catId);
      As.lv.push(Number(row.LandValue || 0)); As.reb.push(row.Pensioner === 'Y' ? rebate : null); As.bal.push(arrears);
      // opening balance → dated arrears
      if (arrears > 0 && prior) { Ar.id.push(randomUUID()); Ar.aid.push(asmtId); Ar.amt.push(arrears); }
    }

    const chunk = async (n, fn) => { const CH = 2000; for (let i = 0; i < n; i += CH) await fn(i, Math.min(n, i + CH)); };

    await chunk(Cu.id.length, (a, b) => c.query(
      `INSERT INTO property.customer (id, customer_number, kind, first_name, last_name, business_name, full_name)
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])`,
      [Cu.id.slice(a, b), Cu.num.slice(a, b), Cu.kind.slice(a, b), Cu.fn.slice(a, b), Cu.ln.slice(a, b), Cu.bn.slice(a, b), Cu.full.slice(a, b)]));

    await chunk(Pr.id.length, (a, b) => c.query(
      `INSERT INTO property.property (id, property_number, formatted_address, status)
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[])`,
      [Pr.id.slice(a, b), Pr.num.slice(a, b), Pr.addr.slice(a, b), Pr.id.slice(a, b).map(() => 'active')]));

    await chunk(Ro.id.length, (a, b) => c.query(
      `INSERT INTO property.property_role (id, property_id, customer_id, role, is_current, is_primary)
       SELECT id, pid, cid, 'owner', true, true FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS u(id, pid, cid)`,
      [Ro.id.slice(a, b), Ro.pid.slice(a, b), Ro.cid.slice(a, b)]));

    await chunk(As.id.length, (a, b) => c.query(
      `INSERT INTO property.rate_assessment (id, assessment_number, property_id, ratepayer_customer_id, rating_category_id, rateable_value, rebate_id, instalment_plan_id, status, effective_date, balance, rateable, service_count)
       SELECT id, num, pid, cid, cat, lv, reb, $9::uuid, 'active', current_date, bal, true, 1
         FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::uuid[], $5::uuid[], $6::numeric[], $7::uuid[], $8::numeric[]) AS u(id, num, pid, cid, cat, lv, reb, bal)`,
      [As.id.slice(a, b), As.num.slice(a, b), As.pid.slice(a, b), As.cid.slice(a, b), As.cat.slice(a, b), As.lv.slice(a, b), As.reb.slice(a, b), As.bal.slice(a, b), plan]));

    if (Ar.id.length && prior) {
      await chunk(Ar.id.length, (a, b) => c.query(
        `INSERT INTO property.assessment_arrears (id, assessment_id, origin_financial_year_id, origin_year_code, due_date, amount)
         SELECT id, aid, $4::uuid, $5, $6::date, amt FROM unnest($1::uuid[], $2::uuid[], $3::numeric[]) AS u(id, aid, amt)`,
        [Ar.id.slice(a, b), Ar.aid.slice(a, b), Ar.amt.slice(a, b), prior.id, prior.code, prior.end_date]));
    }

    return {
      assessments: As.id.length, customers: Cu.id.length, arrearsRows: Ar.id.length,
      unmatchedCat, ms: Date.now() - t0,
    };
  } finally {
    await c.query(`SET session_replication_role = DEFAULT`).catch(() => {});
    if (isPool) c.release();
  }
}

// ---- CLI --------------------------------------------------------------------
if (require.main === module) {
  (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) { console.error('DATABASE_URL is not set.'); process.exit(2); }
    const csvPath = process.argv[2] || path.join(__dirname, '..', 'sample-migration', 'roll.csv');
    const dbName = new URL(url).pathname.replace(/^\//, '');
    const pool = quietPool({ connectionString: url });
    try {
      console.log(`Migrating ${path.basename(csvPath)} into ${dbName}…`);
      const r = await migrateRoll(pool, csvPath);
      console.log(`Done in ${(r.ms / 1000).toFixed(1)}s — ${r.assessments.toLocaleString()} assessments, ${r.customers.toLocaleString()} owners, ${r.arrearsRows.toLocaleString()} with an opening balance.` + (r.unmatchedCat ? `  (${r.unmatchedCat} skipped: unknown category)` : ''));
    } catch (e) { console.error('Migration failed:', e.message); process.exit(1); }
    finally { await pool.end(); }
  })();
}

module.exports = { migrateRoll, parseCsv };
