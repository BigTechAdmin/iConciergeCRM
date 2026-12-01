#!/usr/bin/env node
/**
 * Creates the target database if it does not already exist.
 * Reads DATABASE_URL, connects to the server's default "postgres" database,
 * and issues CREATE DATABASE for the target name when missing.
 *
 *   DATABASE_URL=postgres://user:pass@host:5432/LGERP node createdb.js
 */
const { Client } = require('pg');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }

  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!dbName) { console.error('No database name found in DATABASE_URL'); process.exit(1); }

  // Connect to the maintenance database "postgres" on the same server.
  const admin = new URL(url);
  admin.pathname = '/postgres';

  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount) {
    console.log(`Database "${dbName}" already exists — leaving it as is.`);
  } else {
    // identifier can't be parameterised; dbName comes from the operator's own URL
    await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
    console.log(`Created database "${dbName}".`);
  }
  await client.end();
}
main().catch((e) => { console.error('Could not create database:', e.message); process.exit(1); });
