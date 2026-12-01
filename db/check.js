#!/usr/bin/env node
/**
 * check.js — "is the system writing to my database properly?"
 *
 * Connects to the SAME database the app uses (via DATABASE_URL, loaded from
 * local-config.ps1 by Check-Database.bat) and prints a plain-English health
 * report: what it's connected to, how many records exist in the main tables,
 * and the most recent changes recorded in the audit log. Run it, make a change
 * in the app, run it again — the counts and "most recent change" will move.
 *
 * It only READS. It never changes anything.
 */
const { Client } = require('pg');

function mask(url) {
  // hide the password when we echo the connection back
  try { const u = new URL(url); if (u.password) u.password = '***'; return u.toString(); }
  catch { return '(could not parse DATABASE_URL)'; }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.log('\n  I could not find your database connection.');
    console.log('  Please run Setup.bat once first, then use Check-Database.bat (not this file directly).\n');
    process.exit(1);
  }

  const dbName = (() => { try { return new URL(url).pathname.replace(/^\//, ''); } catch { return '?'; } })();
  const client = new Client({ connectionString: url });

  const line = '='.repeat(58);
  console.log('\n' + line);
  console.log('  DATABASE CHECK');
  console.log(line);

  // 1) Can we connect at all?
  try {
    await client.connect();
  } catch (e) {
    console.log('\n  ❌  COULD NOT CONNECT to the database.');
    console.log('      ' + (e.message || e));
    console.log('\n  This usually means PostgreSQL is not running, or the');
    console.log('  password/port changed. Re-run Setup.bat to fix the connection.\n');
    process.exit(1);
  }

  const now = await client.query('SELECT now() AS t, current_database() AS db, version() AS v');
  console.log('\n  ✅  Connected to database: "' + now.rows[0].db + '"');
  console.log('      Server time: ' + new Date(now.rows[0].t).toLocaleString());
  console.log('      ' + String(now.rows[0].v).split(',')[0]);
  console.log('      Using: ' + mask(url));

  // 2) Record counts in the main tables — proves data is stored
  const counts = [
    ['Properties (active)', `SELECT count(*) FROM property.property WHERE status='active'`],
    ['Parcels / titles', `SELECT count(*) FROM property.parcel`],
    ['Owners & contacts (current)', `SELECT count(*) FROM property.property_role WHERE is_current`],
    ['Buildings / improvements', `SELECT count(*) FROM property.improvement`],
    ['Valuations', `SELECT count(*) FROM property.valuation`],
    ['Attributes on properties', `SELECT count(*) FROM property.property_attribute`],
    ['Streets', `SELECT count(*) FROM property.street`],
    ['Suburbs', `SELECT count(*) FROM property.suburb`],
    ['Documents attached', `SELECT count(*) FROM property.attachment`],
    ['Audit-log entries (all changes)', `SELECT count(*) FROM audit.audit_log`],
  ];
  console.log('\n' + line);
  console.log('  WHAT IS IN THE DATABASE');
  console.log(line);
  for (const [label, sql] of counts) {
    let n = '—';
    try { n = (await client.query(sql)).rows[0].count; } catch (e) { n = 'table missing?'; }
    console.log('   ' + String(n).padStart(6) + '   ' + label);
  }

  // 3) The clearest "is it writing?" signal: the most recent changes.
  console.log('\n' + line);
  console.log('  MOST RECENT CHANGES (newest first)');
  console.log(line);
  try {
    const recent = await client.query(
      `SELECT al.changed_at, al.entity_table, al.action,
              COALESCE(u.display_name, 'system') AS who
         FROM audit.audit_log al
         LEFT JOIN platform.app_user u ON u.id = al.changed_by
        ORDER BY al.changed_at DESC
        LIMIT 12`);
    if (!recent.rowCount) {
      console.log('\n   No changes recorded yet. Add or edit a property in the app,');
      console.log('   then run this check again — you should see it appear here.');
    } else {
      const mostRecent = new Date(recent.rows[0].changed_at);
      const mins = Math.round((Date.now() - mostRecent.getTime()) / 60000);
      const ago = mins <= 0 ? 'just now' : mins === 1 ? '1 minute ago' : mins < 90 ? mins + ' minutes ago' : Math.round(mins / 60) + ' hours ago';
      console.log('\n   Last change was ' + ago + '.\n');
      for (const r of recent.rows) {
        const when = new Date(r.changed_at).toLocaleString();
        const act = r.action.toUpperCase().padEnd(6);
        console.log('   ' + when + '   ' + act + '  ' + r.entity_table + '   by ' + r.who);
      }
    }
  } catch (e) {
    console.log('   Could not read the audit log: ' + (e.message || e));
  }

  console.log('\n' + line);
  console.log('  HOW TO CONFIRM WRITING WORKS');
  console.log(line);
  console.log('   1. Note the "Properties (active)" number above.');
  console.log('   2. In the app, add a new property (or edit one).');
  console.log('   3. Run Check-Database.bat again.');
  console.log('   The count goes up (or the edit shows at the top of');
  console.log('   "Most recent changes"). That confirms your changes are');
  console.log('   being saved to PostgreSQL, not just shown on screen.\n');

  await client.end();
}

main().catch((e) => { console.error('\n  Unexpected error:', e.message || e, '\n'); process.exit(1); });
