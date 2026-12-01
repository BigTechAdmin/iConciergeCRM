#!/usr/bin/env node
/* =============================================================================
 * LGERP — software bill of materials.
 *
 * Writes SBOM.json: every third-party component that ships in the package, its
 * version, its licence and the integrity hash npm recorded for it.
 *
 * WHY THIS EXISTS
 * An auditor asks two questions about third-party code — "what is in it?" and
 * "how do you know when one of them has a vulnerability?" — and a tree of
 * directories answers neither. This answers the first.
 *
 * It answers it OFFLINE, from the same `package-lock.json` files the vendored
 * production trees are built from, which is the only way to be certain the list
 * describes what actually shipped rather than what a registry says today. That
 * matters here more than in most projects: the package carries its dependencies
 * with it, so the zip a council installs IS the dependency set, permanently,
 * until they are handed a new one.
 *
 * It deliberately does NOT run `npm audit`. Audit needs the network, and the
 * release gate has to work on a machine with none — that is the whole premise of
 * the offline install. Vulnerability scanning is the second question and belongs
 * in a step that has a connection; RELEASE.md says so.
 *
 * Dev dependencies are excluded, because they are excluded from the package.
 * Shipping a bill of materials that lists a test framework a council does not
 * have would be worse than useless: it invites them to chase a CVE in something
 * that is not there.
 *
 * Run:  node db/sbom.js        (writes <repo>/SBOM.json)
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// The trees package.sh vendors. Keep in step with it.
//
// `service` was on this list until the boot-time install was rebuilt on
// schtasks.exe. Its one dependency was `node-windows`, which vendors winsw.exe
// and sudo.exe — the binaries that made Windows Defender delete a customer's
// download of LGERP.zip as Trojan:Win32/MalUri.A!cl. service/ now has no
// package.json and nothing third-party in it, so it contributes no components.
const TREES = ['db', 'apps/api'];
/* The staff web app and the resident app ship as BUILT bundles: their
   dependencies are compiled into the JavaScript in dist/, so they are inside
   the package just as surely as node_modules is for the API, only in another
   form. They were left out of this register, which made it a list of half of
   what a council is running (WF-H10). Listed now, marked bundled. */
const BUNDLED_TREES = ['apps/web', 'apps/mobile'];

function componentsFor(rel, bundled = false) {
  const lockPath = path.join(ROOT, rel, 'package-lock.json');
  if (!fs.existsSync(lockPath)) return [];
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const out = [];
  for (const [key, v] of Object.entries(lock.packages || {})) {
    // "" is the root project itself; `dev` is not shipped; `link` is a workspace
    // pointer rather than a package.
    if (!key || v.dev || v.link) continue;
    // npm keys nested packages by their full path; the name is the last segment
    // after the final node_modules, and scoped packages keep their @scope/.
    const name = v.name || key.replace(/^.*node_modules\//, '');
    out.push({
      tree: rel,
      name,
      version: v.version || '',
      license: v.license || '',
      resolved: v.resolved || '',
      integrity: v.integrity || '',
      ...(bundled ? { shippedAs: 'bundled into dist' } : {}),
    });
  }
  return out;
}

function main() {
  const all = [...TREES.flatMap((t) => componentsFor(t)), ...BUNDLED_TREES.flatMap((t) => componentsFor(t, true))];
  // The same package can legitimately appear in more than one tree at the same
  // version; list it once per tree it ships in, but not twice for one tree.
  const seen = new Map();
  for (const c of all) seen.set(`${c.tree}|${c.name}|${c.version}`, c);
  const components = [...seen.values()]
    .sort((a, b) => (a.name + a.tree).localeCompare(b.name + b.tree));

  const licences = {};
  for (const c of components) {
    const l = c.license || '(unstated)';
    licences[l] = (licences[l] || 0) + 1;
  }

  const versionTs = fs.readFileSync(path.join(ROOT, 'apps/api/src/version.ts'), 'utf8');
  const build = (versionTs.match(/APP_BUILD\s*=\s*['"]([^'"]+)/) || [])[1] || '';

  const sbom = {
    generatedAt: new Date().toISOString(),
    build,
    note: 'Production dependencies only, generated offline from the shipped lock files. '
        + 'This is exactly what is inside the package. Dev dependencies are excluded because '
        + 'they are not shipped. Vulnerability scanning is a separate step that needs network '
        + 'access — see RELEASE.md.',
    trees: [...TREES, ...BUNDLED_TREES],
    componentCount: components.length,
    licences,
    components,
  };
  const outPath = path.join(ROOT, 'SBOM.json');
  fs.writeFileSync(outPath, JSON.stringify(sbom, null, 2) + '\n');

  const summary = Object.entries(licences).sort((a, b) => b[1] - a[1])
    .map(([l, n]) => `${l} x${n}`).join(', ');
  console.log(`  ${components.length} components across ${TREES.length + BUNDLED_TREES.length} trees`);
  console.log(`  licences: ${summary}`);
  // An unstated licence is the one an auditor will ask about, so say it loudly
  // rather than leaving it to be discovered in the JSON.
  const unstated = components.filter((c) => !c.license);
  if (unstated.length) {
    console.log(`  NOTE: ${unstated.length} component(s) declare no licence: `
      + unstated.slice(0, 8).map((c) => c.name).join(', ') + (unstated.length > 8 ? '…' : ''));
  }
}

main();
