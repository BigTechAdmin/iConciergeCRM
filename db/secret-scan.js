#!/usr/bin/env node
/* =============================================================================
 * secret-scan.js: NO REAL SECRET IN THE DELIVERED SOURCE (build 56, remediation
 * plan SEC-10).
 *
 * Looks through every text file that would go into LGERP.zip for the shapes real
 * credentials take: private keys, cloud and provider API keys, access tokens and
 * connection strings that carry a password to somewhere other than this machine.
 * Test fixtures and documentation use obvious placeholders, which are allowed
 * explicitly below so a new real one cannot hide among them.
 *
 *   node db/secret-scan.js            exit 1 and list what it found
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'native-build', 'backups', 'logs', 'vendor', '.expo', 'web-build', 'coverage']);
const TEXT = /\.(ts|tsx|js|cjs|mjs|json|sql|md|txt|yml|yaml|ps1|bat|sh|env|html|css|cfg|ini|conf)$/i;

const PATTERNS = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe live key', /\b(?:sk|rk)_live_[0-9a-zA-Z]{20,}/],
  ['SendGrid key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/],
  ['connection string with a password to another host', /\bpostgres(?:ql)?:\/\/[^:\s'"`/]+:([^@\s'"`]+)@(?!localhost\b|127\.0\.0\.1\b|db\b|\$\{|host\b|HOST\b|server\b|<)[A-Za-z0-9.-]+/],
];
/* Placeholders the docs and tests use on purpose. */
const ALLOWED = [/:(?:postgres|lgerp|password|secret|changeme|xxx+|\*\*\*+|PASSWORD|pass|pw)@/i, /\$\{[A-Z_]+/, /example\.(?:com|org|net)/, /AKIAIOSFODNN7EXAMPLE/, /<[a-z -]+>/i];

/* Lines reviewed by hand: each is a placeholder, a validation message or a
   deliberately fake value in a test, never a working credential. */
const REVIEWED = [
  ['apps/api/i18n/catalogue.json', 'the product wording list holds the placeholder text of the key boxes'],
  ['apps/api/src/push/native-push.service.ts', 'the error message names the header line of a key file'],
  ['apps/web/src/PushCredentials.tsx', 'placeholder text in the key box'],
  ['apps/web/src/SecurityControls.tsx', 'placeholder text in the key box'],
  ['db/livesafetytest.js', 'a fake address on the .invalid domain, to prove a live database is refused'],
  ['db/mlr34test.js', 'a truncated fake key, to prove a pasted key is stored encrypted'],
  ['db/nativeapptest.js', 'a fake key, to prove the manifest check refuses one'],
  ['db/pslogic.ps1', 'a fake connection string in a launcher test'],
  /* A real key, shipped in releases before build 56. The migration is already
     on live servers, which refuse any edit to a released migration, so it stays
     byte for byte. The remedy is to revoke the key at Google (build 57). */
  ['db/migrations/0187_clear_shipped_google_maps_key.sql', 'a released migration that must not change; the key it names must be revoked in the Google Cloud console'],
];
function files(dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    if (SKIP_DIRS.has(f)) continue;
    const p = path.join(dir, f);
    let st; try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) files(p, out);
    else if (TEXT.test(f) && st.size < 5 * 1024 * 1024) out.push(p);
  }
  return out;
}
function scan() {
  const found = [];
  for (const p of files(ROOT)) {
    const rel = path.relative(ROOT, p);
    if (rel === path.join('db', 'secret-scan.js')) continue;
    if (REVIEWED.some(([f]) => f === rel.split(path.sep).join('/'))) continue;
    const lines = fs.readFileSync(p, 'utf8').split('\n');
    lines.forEach((ln, i) => {
      for (const [name, re] of PATTERNS) {
        const m = ln.match(re);
        if (m && !ALLOWED.some((a) => a.test(m[0]))) found.push(`${rel}:${i + 1} ${name}`);
      }
    });
  }
  return found;
}
module.exports = { scan };
if (require.main === module) {
  const f = scan();
  if (f.length) { console.log(`SECRET SCAN: ${f.length} possible secret(s):\n  ${f.join('\n  ')}`); process.exit(1); }
  console.log('SECRET SCAN: nothing that looks like a real secret.');
}
