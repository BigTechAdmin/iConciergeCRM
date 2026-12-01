/* =============================================================================
 * LGERP — bulk rating-roll generator (scale / load testing).
 *
 * Seeds N realistic rate assessments into the database the DATABASE_URL points
 * at, so we can prove the rating engine (levy, interest, EOFY, reports) stays
 * correct AND fast at real-council size rather than the ~34-record demo.
 *
 * It generates, per assessment: a property + address, a rating category (spread
 * across all configured categories), a rateable value, an instalment plan, a
 * pensioner rebate on roughly 1 in 7, and dated arrears on roughly 1 in 3. All
 * of it is DETERMINISTIC (derived from the row index) so runs reproduce exactly.
 *
 * Everything is inserted with a distinct "LT" prefix so it never collides with,
 * and is easy to distinguish from, real or demo data.
 *
 * Usage:
 *   DATABASE_URL=…  node db/genroll.js [count]      (default 50000)
 * Or require() it:  await generateRoll(pool, count)
 *
 * NOTE: intended for THROWAWAY / test databases. It refuses to touch a database
 * whose name doesn't look like a test database unless you pass --force.
 * ===========================================================================*/
const quietPool = require('./quietpool');

const PREFIX = 'LT'; // "load test"

async function generateRoll(poolOrClient, count) {
  const t0 = Date.now();
  // Use a single dedicated connection: we disable triggers for the session so the
  // bulk insert doesn't fire the per-row property→assessment auto-create, the
  // per-row audit and the address-compose triggers (they'd make a 50k load take
  // minutes and double the assessments). We supply the finished values directly.
  const isPool = typeof poolOrClient.connect === 'function' && !poolOrClient.release;
  const pool = await (isPool ? poolOrClient.connect() : poolOrClient);
  try {
  await pool.query(`SET session_replication_role = replica`);
  // ---- resolve references from the seeded configuration -----------------
  const cur = (await pool.query(`SELECT id, start_date FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
  if (!cur) throw new Error('No current financial year — seed the database first.');
  // categories that actually have config for the current year (so the levy raises them)
  const cats = (await pool.query(
    `SELECT DISTINCT rc.id FROM property.rating_category rc
       JOIN property.rate_config cfg ON cfg.rating_category_id=rc.id AND cfg.financial_year_id=$1
      ORDER BY rc.id`, [cur.id])).rows.map((r) => r.id);
  if (!cats.length) throw new Error('No rating categories have current-year config — cannot levy.');
  const plan = (await pool.query(`SELECT id FROM property.instalment_plan WHERE is_default ORDER BY 1 LIMIT 1`)).rows[0]?.id || null;
  const rebate = (await pool.query(`SELECT id FROM property.rate_rebate ORDER BY 1 LIMIT 1`)).rows[0]?.id || null;
  // a genuinely prior (past) year to anchor arrears against
  const prior = (await pool.query(
    `SELECT id, code, end_date FROM property.financial_year
      WHERE end_date < $1 ORDER BY end_date DESC LIMIT 1`, [cur.start_date])).rows[0];

  // ---- build a category-id VALUES list for a set-based lookup by index ----
  const catValues = cats.map((id, i) => `(${i}, '${id}'::uuid)`).join(',');
  const nCats = cats.length;

  // ---- 1) properties ------------------------------------------------------
  await pool.query(
    `INSERT INTO property.property (property_number, formatted_address, status)
     SELECT '${PREFIX}' || lpad(g::text, 7, '0'),
            g || ' Scale Test Street, Testville NSW 2999',
            'active'
       FROM generate_series(1, $1) g`, [count]);

  // ---- 2) assessments -----------------------------------------------------
  // rateable value: deterministic spread 150k–950k; rebate on ~1/7; value drives ad valorem.
  await pool.query(
    `WITH cat(idx, id) AS (VALUES ${catValues})
     INSERT INTO property.rate_assessment
       (assessment_number, property_id, rating_category_id, rateable_value,
        rebate_id, instalment_plan_id, status, effective_date, balance, rateable, service_count)
     SELECT '${PREFIX}' || lpad(g::text, 7, '0'),
            p.id,
            cat.id,
            150000 + ((g * 7919) % 800000),
            CASE WHEN g % 7 = 0 THEN $2::uuid ELSE NULL END,
            $3::uuid,
            'active', current_date, 0, true, 1
       FROM generate_series(1, $1) g
       JOIN cat ON cat.idx = g % ${nCats}
       JOIN property.property p ON p.property_number = '${PREFIX}' || lpad(g::text, 7, '0')`,
    [count, rebate, plan]);

  // ---- 3) arrears on ~1/3 (anchored to a prior year) ----------------------
  let arrearsCount = 0;
  if (prior) {
    const res = await pool.query(
      `INSERT INTO property.assessment_arrears
         (assessment_id, origin_financial_year_id, origin_year_code, due_date, amount)
       SELECT ra.id, $1::uuid, $2, $3::date, 300 + ((substr(ra.assessment_number, 3)::int * 131) % 1700)
         FROM property.rate_assessment ra
        WHERE ra.assessment_number LIKE '${PREFIX}%'
          AND (substr(ra.assessment_number, 3)::int) % 3 = 0
       ON CONFLICT (assessment_id, origin_financial_year_id) DO NOTHING`,
      [prior.id, prior.code, prior.end_date]);
    arrearsCount = res.rowCount;
  }

    return { count, categories: nCats, withRebate: Math.floor(count / 7), withArrears: arrearsCount, ms: Date.now() - t0 };
  } finally {
    await pool.query(`SET session_replication_role = DEFAULT`).catch(() => {});
    if (isPool) pool.release();
  }
}

// ---- CLI --------------------------------------------------------------------
if (require.main === module) {
  (async () => {
    const count = Number(process.argv[2] || 50000);
    const force = process.argv.includes('--force');
    const url = process.env.DATABASE_URL;
    if (!url) { console.error('DATABASE_URL is not set.'); process.exit(2); }
    const dbName = new URL(url).pathname.replace(/^\//, '');
    if (!/test|scale|load|tmp|throwaway/i.test(dbName) && !force) {
      console.error(`Refusing to generate into "${dbName}" — it doesn't look like a test database. Pass --force to override.`);
      process.exit(2);
    }
    const pool = quietPool({ connectionString: url });
    try {
      console.log(`Generating ${count.toLocaleString()} assessments into ${dbName}…`);
      const r = await generateRoll(pool, count);
      console.log(`Done in ${(r.ms / 1000).toFixed(1)}s — ${r.count.toLocaleString()} assessments across ${r.categories} categories, ${r.withRebate.toLocaleString()} rebated, ${r.withArrears.toLocaleString()} with arrears.`);
    } catch (e) {
      console.error('Generation failed:', e.message); process.exit(1);
    } finally {
      await pool.end();
    }
  })();
}

module.exports = { generateRoll, PREFIX };
