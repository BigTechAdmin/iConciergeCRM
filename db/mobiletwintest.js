/* =============================================================================
 * mobiletwintest.js: the resident app's two folders say the same thing.
 *
 * WHY THERE ARE TWO. On 30 October 2026 the team took a copy of apps/mobile into
 * apps/MobileApp and made it the folder they build and package the native app
 * from, with their own changes (the start-up bootstrap renamed from bootstrap.ts
 * to runBootstrap.ts so it no longer collides with Bootstrap.tsx on a
 * case-insensitive Windows disk, TypeScript 6, and their own git history).
 * Their instruction was that MobileApp is the one to use from now on and that
 * its changes must not be overwritten.
 *
 * apps/mobile is still where this repository's release gate builds the resident
 * PWA and where a hundred-odd scripts, documents and suites look. Moving all of
 * that in one delivery would have been the riskiest change in the release for
 * no gain to anybody using the app, so the two are kept as twins instead:
 *
 *   * resident app SOURCE (src/) is edited in apps/MobileApp and copied to
 *     apps/mobile, never the other way round;
 *   * MobileApp's own package.json, tsconfig.json and .git are theirs and are
 *     not touched by a delivery.
 *
 * This suite is what stops the two drifting. If it fails, somebody changed one
 * src/ tree and not the other: copy MobileApp/src over mobile/src (or, if the
 * change was made in apps/mobile by mistake, the other way and then check it).
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const A = path.join(ROOT, 'apps', 'MobileApp', 'src');
const B = path.join(ROOT, 'apps', 'mobile', 'src');
let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }

function walk(dir, base = dir, out = new Map()) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.set(path.relative(base, p).split(path.sep).join('/'), crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
  }
  return out;
}

console.log('LGERP resident app twins (apps/MobileApp and apps/mobile)');
if (!fs.existsSync(A)) {
  // A clean checkout without the team's folder is a legitimate state; say so loudly.
  console.log('  -  apps/MobileApp is not in this copy, so there is nothing to compare. SKIPPED, not passed.');
  console.log('\nRESULT: 0 passed, 0 failed');
  process.exit(0);
}
const a = walk(A), b = walk(B);
ok('Both trees were read', a.size > 50 && b.size > 50, `${a.size} / ${b.size} files`);
const onlyA = [...a.keys()].filter((k) => !b.has(k));
const onlyB = [...b.keys()].filter((k) => !a.has(k));
const differ = [...a.keys()].filter((k) => b.has(k) && a.get(k) !== b.get(k));
ok('Every MobileApp source file is in apps/mobile', onlyA.length === 0, onlyA.join(', '));
ok('apps/mobile has no source file MobileApp lacks', onlyB.length === 0, onlyB.join(', '));
ok('Every shared source file is byte-identical', differ.length === 0, differ.join(', '));
// The case collision that started MobileApp must not come back in either tree.
for (const [label, dir] of [['MobileApp', A], ['mobile', B]]) {
  const names = [...walk(dir).keys()];
  const lower = new Map();
  const clash = [];
  for (const n of names) { const k = n.toLowerCase(); if (lower.has(k)) clash.push(`${lower.get(k)} / ${n}`); else lower.set(k, n); }
  ok(`No two files in ${label}/src differ only by case (they collide on a Windows disk)`, clash.length === 0, clash.join(', '));
}
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log('Failed:\n  - ' + fails.join('\n  - ')); process.exit(1); }
