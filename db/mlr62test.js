#!/usr/bin/env node
/* =============================================================================
 * Build 62: the test deploy fix.
 *
 * Build 61's Deploy-LGERP.ps1 stopped a NIRC test deploy with "tar.exe: could not
 * chdir to '/opt/lgerp-test'". PowerShell variable names ignore case, and the new
 * check of the server's copy stored its folder in $root, which is the same variable
 * as the script's own -Root parameter (this PC's repository folder). The bundle was
 * then made from a folder that does not exist on the PC. Nothing reached the server.
 *
 * This suite reads the deploy script and refuses any script-level variable whose
 * name is a parameter's name in another case, so the mistake cannot come back.
 * Source checks only; no database.
 * ============================================================================== */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ✓  ${n}`); } else { fail++; console.log(`  ✗  ${n}${d ? `   ${d}` : ''}`); } };

const ps = read('deploy/Deploy-LGERP.ps1');
const params = [...(ps.match(/param\(([\s\S]*?)\n\)/) || ['', ''])[1].matchAll(/\$([A-Za-z][A-Za-z0-9_]*)/g)].map((m) => m[1]);
ok('The deploy script declares its parameters', params.includes('Root') && params.includes('Test') && params.includes('Session'), params.join(','));
/* Every variable written or read anywhere, with its exact spelling. */
const used = [...ps.matchAll(/\$([A-Za-z][A-Za-z0-9_]*)/g)].map((m) => m[1]);
const clashes = [...new Set(used.filter((v) => params.some((p) => p.toLowerCase() === v.toLowerCase() && p !== v)))];
ok('No variable reuses a parameter\'s name in another case (PowerShell names ignore case, so it would overwrite the parameter)', clashes.length === 0, clashes.join(', '));
ok('…in particular the server copy\'s folder is not kept in $root, which is the repository folder', !/\$root\b/.test(ps) && /\$serverCopyRoot = \[string\]\$server\.root/.test(ps));
ok('The bundle is still made from this PC\'s repository folder', /'-C', \$Root\)/.test(ps));
ok('The test deploy still refuses a server script that works on live', /The server's test release script is working on LIVE/.test(ps));
ok('The script is plain ASCII, as Windows PowerShell 5.1 reads it', !/[^\x00-\x7F]/.test(ps));
ok('The build is stamped 62 or later', /crm-2026-1[12]-(6[2-9]|[7-9][0-9])/.test(read('apps/api/src/version.ts')));

console.log(`\nBuild 62: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
