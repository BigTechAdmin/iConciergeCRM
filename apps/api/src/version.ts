import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * A human-readable build stamp for the running API. Bumped on each delivery so a
 * screenshot (or /health) makes it obvious which build is actually being served —
 * the fastest way to tell an updated deployment from a stale one.
 */
export const APP_BUILD = 'crm-2026-11-66';

/** The product's name, as every screen, email and document shows it. The
 *  package, the launchers, the folder and the LGERP_ settings keep their
 *  names, so an installed copy starts exactly as it did. */
export const PRODUCT_NAME = 'iConciergeCRM';

/* =============================================================================
 * THE CONTENT IDENTITY: the question APP_BUILD cannot answer.
 *
 * APP_BUILD above is typed by a person, so it identifies an INTENTION rather than
 * an artefact, and two different trees can therefore wear the same one. That has
 * already happened: a delivered LGERP.zip carried setup-windows.ps1 at 543 lines
 * with two -LiteralPath uses and no version floors, while the tree it was
 * supposedly built from had 733 lines, sixteen -LiteralPath uses and both floors.
 * Both stamped `powershell-parsed-2026-09-12b`. The install dead end was still in
 * the deliverable and /health said everything was fine.
 *
 * So packaging also writes an identifier nobody types. build-manifest.txt holds
 * one `<sha256>  <path>` line per shipped file and build-id.json holds the
 * SHA-256 of that manifest, shortened to twelve characters. Both travel inside
 * LGERP.zip. See db/buildid.js for the whole scheme and what it deliberately
 * leaves out.
 *
 * This file surfaces two facts at /health, which is where this project settles
 * arguments:
 *
 *   packageId     what build-id.json in this install folder says shipped.
 *   packageCheck  whether the FILES still hash to what that manifest recorded.
 *
 * The second one is the part that matters on a support call. It catches a new zip
 * extracted over an old folder, a .ps1 patched in place on the council's PC, and
 * a dist rebuilt by hand. It also catches a running binary that came from a
 * different package than the folder around it, without needing a special case for
 * it: apps/api/dist/version.js is one of the hashed files, so a different
 * APP_BUILD in the running code IS a changed file and gets named as one.
 *
 * ======================= WHY IT DOES NOT SLOW /health DOWN ===================
 *
 * /health is a liveness probe and is deliberately static, so re-hashing thirty
 * megabytes must never happen inside a request. It does not: the first call reads
 * one small JSON file and starts the re-hash IN THE BACKGROUND, reporting
 * `checking` until it lands a fraction of a second later. Every call after that
 * reads cached state. Nothing here throws, because a probe that fails because the
 * identity check failed would be a worse fault than the one it is reporting.
 * ===========================================================================*/

/** What the file check has concluded so far. */
export type PackageCheck =
  | 'unpackaged'   // no build-id.json above this code: a development tree, never packaged
  | 'checking'     // the background re-hash is still running
  | 'matches'      // every shipped file still hashes to what the package recorded
  | 'differs'      // at least one shipped file has changed or gone missing
  | 'unreadable';  // the identity files are there but could not be read or parsed

export interface PackageIdentity {
  packageId: string | null;
  packageCheck: PackageCheck;
  /** Up to five names, only when packageCheck is 'differs'. The log has them all. */
  packageChanged?: string[];
  /** How many shipped files differ in total, only when packageCheck is 'differs'. */
  packageChangedCount?: number;
}

const IDENTITY_FILE = 'build-id.json';
const MANIFEST_FILE = 'build-manifest.txt';

let started = false;
let packageId: string | null = null;
let check: PackageCheck = 'unpackaged';
let changed: string[] = [];

/**
 * Walk up from the compiled code looking for the identity files.
 *
 * The install root is three levels above apps/api/dist, but the same code runs
 * from apps/api/src under the development toolchain, so the depth is not fixed
 * and is searched for rather than assumed. Six levels is well past either.
 */
function findInstallRoot(): string | null {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, IDENTITY_FILE)) && existsSync(join(dir, MANIFEST_FILE))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * Re-hash every file the shipped manifest names. Sequential on purpose: one file
 * in flight at a time yields to the event loop between each, so a background
 * check of sixteen hundred files never competes with a council's actual requests.
 */
async function reverify(root: string): Promise<void> {
  try {
    const manifest = await readFile(join(root, MANIFEST_FILE), 'utf8');
    const differs: string[] = [];
    for (const line of manifest.split('\n')) {
      if (!line) continue;
      const at = line.indexOf('  ');
      if (at < 0) continue;
      const want = line.slice(0, at);
      const rel = line.slice(at + 2);
      let got: string;
      try {
        got = createHash('sha256').update(await readFile(join(root, rel))).digest('hex');
      } catch {
        differs.push(rel);   // gone, or unreadable. Either way it is not what shipped.
        continue;
      }
      if (got !== want) differs.push(rel);
    }
    changed = differs;
    check = differs.length === 0 ? 'matches' : 'differs';
    if (differs.length) {
      // Said out loud in the server window as well as at /health. The whole
      // reason this exists is that a stale package is only ever fixed by
      // somebody noticing, and nobody reads a file they have no reason to open.
      console.error(
        `LGERP: this install does not match the package it claims to be (${packageId ?? 'unknown'}). `
        + `${differs.length} shipped file(s) have changed or are missing: ${differs.slice(0, 20).join(', ')}`
        + `${differs.length > 20 ? ', and more' : ''}. Run: node db/buildid.js --verify`,
      );
    }
  } catch {
    check = 'unreadable';
  }
}

function start(): void {
  started = true;
  try {
    const root = findInstallRoot();
    if (!root) { check = 'unpackaged'; return; }
    const card = JSON.parse(readFileSync(join(root, IDENTITY_FILE), 'utf8')) as { id?: unknown };
    packageId = typeof card.id === 'string' ? card.id : null;
    check = 'checking';
    void reverify(root);
  } catch {
    check = 'unreadable';
  }
}

/**
 * Which package this install came from, and whether its files still say so.
 *
 * Cheap and synchronous: the first call reads one small file and starts the
 * background check, and every call after that reads cached state.
 */
export function packageIdentity(): PackageIdentity {
  if (!started) start();
  const out: PackageIdentity = { packageId, packageCheck: check };
  if (check === 'differs') {
    out.packageChanged = changed.slice(0, 5);
    out.packageChangedCount = changed.length;
  }
  return out;
}
