/* =============================================================================
 * LGERP — bulk resident / service-request generator (scale & load testing).
 *
 * genroll.js builds a large RATING roll. This builds the other half of a large
 * council: the customers, resident portal accounts and service requests that the
 * 400-staff / 100,000-resident target is actually about. Without both, a load
 * test measures an empty database and proves nothing.
 *
 * It generates, deterministically from the row index so runs reproduce exactly:
 *   - N customers with realistic names, emails and mobile numbers
 *   - a resident portal account for roughly 1 in 2 of them
 *   - service requests spread across the configured request types and statuses,
 *     dated across the last two years, with a realistic tail of long-running ones
 *   - property links for roughly 3 in 4, so "my properties" is not empty
 *
 * Everything carries an "LT" prefix so it never collides with, and is trivial to
 * distinguish from, real or demo data.
 *
 * Usage:
 *   DATABASE_URL=…  node db/genresidents.js [customers] [requests]
 *                   (defaults: 100000 customers, 250000 requests)
 * Or require() it:  await generateResidents(pool, { customers, requests })
 *
 * NOTE: intended for THROWAWAY / test databases. It refuses to touch a database
 * whose name doesn't look like a test database unless you pass --force.
 * ===========================================================================*/
const quietPool = require('./quietpool');

const PREFIX = 'LT';

const FIRST = ['Ava', 'Oliver', 'Charlotte', 'William', 'Amelia', 'Jack', 'Isla', 'Noah', 'Mia', 'Thomas',
  'Grace', 'Henry', 'Chloe', 'Leo', 'Zoe', 'Lucas', 'Ruby', 'Ethan', 'Sofia', 'Hugo',
  'Priya', 'Wei', 'Fatima', 'Diego', 'Anh', 'Yusuf', 'Nina', 'Omar', 'Layla', 'Sione'];
const LAST = ['Nguyen', 'Smith', 'Patel', 'Wilson', 'Chen', 'Brown', 'Singh', 'Taylor', 'Kaur', 'Lee',
  'Martin', 'Ali', 'Walker', 'Tran', 'Clarke', 'Hall', 'Young', 'Wright', 'Scott', 'Green'];

const DESCRIPTIONS = [
  'Large pothole in the middle of the road, getting worse after the rain.',
  'Street light out for the past week — the whole corner is dark at night.',
  'Overflowing bin at the park, has not been collected this fortnight.',
  'Fallen branch blocking the footpath after the storm.',
  'Graffiti on the wall of the community centre.',
  'Blocked stormwater drain, water pooling across the driveway.',
  'Abandoned trolley in the reserve near the playground.',
  'Loose paver on the footpath — someone is going to trip on it.',
  'Dumped mattress and two chairs on the nature strip.',
  'Tree roots lifting the kerb outside the property.',
];

/**
 * Bulk-insert in batches of this many rows. Large enough that per-statement
 * overhead disappears, small enough that a single statement's parameter list
 * stays well inside PostgreSQL's 65,535 bound-parameter limit.
 */
const BATCH = 500;

async function generateResidents(poolOrClient, opts = {}) {
  const customers = Number(opts.customers ?? 100_000);
  const requests = Number(opts.requests ?? 250_000);
  const t0 = Date.now();
  const q = (text, params) => poolOrClient.query(text, params);

  // One bcrypt hash, reused for every generated account. Hashing 100,000
  // passwords at cost 10 would take hours of database CPU and prove nothing —
  // the load test signs in as a handful of accounts, and every generated
  // resident shares the same password.
  const sharedHash = (await q(`SELECT crypt('LoadTest1', gen_salt('bf',10)) AS h`)).rows[0].h;

  // Reference data the generated rows hang off.
  const types = (await q(`SELECT id FROM property.sr_request_type WHERE is_active ORDER BY id`)).rows.map((r) => r.id);
  const statuses = (await q(`SELECT id, is_final FROM property.sr_status WHERE is_active ORDER BY sort_order`)).rows;
  const properties = (await q(`SELECT id FROM property.property ORDER BY id LIMIT 200000`)).rows.map((r) => r.id);
  if (!types.length || !statuses.length) {
    throw new Error('No service-request types or statuses found — run the seeds first.');
  }

  console.log(`Generating ${customers.toLocaleString()} customers…`);
  const customerIds = [];
  for (let start = 0; start < customers; start += BATCH) {
    const n = Math.min(BATCH, customers - start);
    const values = [];
    const params = [];
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      const first = FIRST[idx % FIRST.length];
      const last = LAST[Math.floor(idx / FIRST.length) % LAST.length];
      const p = params.length;
      params.push(
        `${PREFIX}C${String(idx).padStart(7, '0')}`,          // customer_number
        `${first} ${last}`,                                    // full_name
        `${first.toLowerCase()}.${last.toLowerCase()}.${idx}@example.test`,
        `04${String(10_000_000 + (idx * 7919) % 89_999_999).slice(0, 8)}`,
      );
      values.push(`($${p + 1},$${p + 2},$${p + 3},$${p + 4})`);
    }
    const rows = await q(
      `INSERT INTO property.customer (customer_number, full_name, email, phone)
            VALUES ${values.join(',')}
       ON CONFLICT (customer_number) DO NOTHING
         RETURNING id`, params);
    for (const r of rows.rows) customerIds.push(r.id);
    if ((start / BATCH) % 40 === 0) process.stdout.write(`  ${start.toLocaleString()}\r`);
  }
  console.log(`  ${customerIds.length.toLocaleString()} customers inserted.`);

  // Portal accounts for roughly half of them — the population that actually
  // signs in to the resident app.
  console.log('Generating resident portal accounts…');
  let accounts = 0;
  for (let start = 0; start < customerIds.length; start += BATCH) {
    const slice = customerIds.slice(start, start + BATCH).filter((_, i) => (start + i) % 2 === 0);
    if (!slice.length) continue;
    const values = []; const params = [];
    for (let i = 0; i < slice.length; i++) {
      const p = params.length;
      params.push(slice[i], `resident.${PREFIX.toLowerCase()}.${start + i}@example.test`, sharedHash);
      values.push(`($${p + 1},$${p + 2},$${p + 3})`);
    }
    const r = await q(
      `INSERT INTO property.portal_account (customer_id, email, password_hash)
            VALUES ${values.join(',')}
       ON CONFLICT DO NOTHING`, params);
    accounts += r.rowCount ?? 0;
  }
  console.log(`  ${accounts.toLocaleString()} portal accounts inserted.`);

  // Property links, so "my properties" and property-scoped screens are not empty.
  if (properties.length) {
    console.log('Linking residents to properties…');
    let links = 0;
    for (let start = 0; start < customerIds.length; start += BATCH) {
      const values = []; const params = [];
      for (let i = 0; i < Math.min(BATCH, customerIds.length - start); i++) {
        const idx = start + i;
        if (idx % 4 === 3) continue;                          // ~3 in 4 have a property
        const p = params.length;
        params.push(properties[idx % properties.length], customerIds[idx], 'owner');
        values.push(`($${p + 1},$${p + 2},$${p + 3})`);
      }
      if (!values.length) continue;
      const r = await q(
        `INSERT INTO property.property_role (property_id, customer_id, role) VALUES ${values.join(',')}`, params);
      links += r.rowCount ?? 0;
    }
    console.log(`  ${links.toLocaleString()} property links inserted.`);
  }

  console.log(`Generating ${requests.toLocaleString()} service requests…`);
  let made = 0;
  for (let start = 0; start < requests; start += BATCH) {
    const n = Math.min(BATCH, requests - start);
    const values = []; const params = [];
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      const st = statuses[idx % statuses.length];
      // Spread across two years, with newer requests more common — which is what
      // makes an index on (received_date DESC) worth having.
      const daysAgo = Math.floor((idx % 730) * (idx % 3 === 0 ? 0.3 : 1));
      const p = params.length;
      params.push(
        `${PREFIX}SR${String(idx).padStart(8, '0')}`,
        types[idx % types.length],
        customerIds.length ? customerIds[idx % customerIds.length] : null,
        properties.length ? properties[idx % properties.length] : null,
        DESCRIPTIONS[idx % DESCRIPTIONS.length],
        st.id,
        String(daysAgo),
        st.is_final ? String(Math.max(1, daysAgo - 3)) : null,
      );
      values.push(`($${p + 1},$${p + 2},$${p + 3},$${p + 4},$${p + 5},$${p + 6},` +
                  `now() - ($${p + 7} || ' days')::interval,` +
                  `CASE WHEN $${p + 8}::text IS NULL THEN NULL ELSE now() - ($${p + 8} || ' days')::interval END)`);
    }
    await q(
      `INSERT INTO property.service_request
              (reference_number, type_id, customer_id, property_id, description, status_id, received_date, finalised_date)
            VALUES ${values.join(',')}
       ON CONFLICT (reference_number) DO NOTHING`, params);
    made += n;
    if ((start / BATCH) % 40 === 0) process.stdout.write(`  ${made.toLocaleString()}\r`);
  }
  console.log(`  ${made.toLocaleString()} service requests inserted.`);

  // ANALYZE so the planner has statistics for the tables that just grew by
  // orders of magnitude. Without this the first load test measures bad plans
  // rather than the system.
  console.log('Refreshing planner statistics…');
  await q(`ANALYZE property.customer`);
  await q(`ANALYZE property.service_request`);
  await q(`ANALYZE property.property_role`);
  await q(`ANALYZE property.portal_account`);

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`Done in ${secs}s.`);
  return { customers: customerIds.length, accounts, requests: made };
}

if (require.main === module) {
  (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) { console.error('DATABASE_URL is not set.'); process.exit(2); }
    const dbName = new URL(url).pathname.replace('/', '');
    const looksLikeTest = /test|load|scale|demo|scratch/i.test(dbName);
    if (!looksLikeTest && !process.argv.includes('--force')) {
      console.error(`Refusing to write bulk test data into "${dbName}" — it does not look like a test database.`);
      console.error('Re-run against a throwaway database, or pass --force if you are certain.');
      process.exit(2);
    }
    const pool = quietPool({ connectionString: url });
    try {
      const r = await generateResidents(pool, {
        customers: Number(process.argv[2]) || 100_000,
        requests: Number(process.argv[3]) || 250_000,
      });
      console.log(JSON.stringify(r));
    } finally {
      await pool.end();
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { generateResidents, PREFIX };
