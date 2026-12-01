#!/usr/bin/env node
/* =============================================================================
 * buildid.js: THE CONTENT IDENTITY OF THIS COPY OF LGERP.
 *
 *   node db/buildid.js                 print what this copy is
 *   node db/buildid.js --verify        re-hash every shipped file and compare
 *   node db/buildid.js --write ...     (packaging only, see --write below)
 *
 * ======================= THE FAILURE THIS EXISTS TO END ======================
 *
 * APP_BUILD is typed by a person. That makes it a statement of INTENT, not a
 * property of the artefact, and two different trees can therefore wear the same
 * stamp. That is not hypothetical. A delivered LGERP.zip carried
 * setup-windows.ps1 at 543 lines with two -LiteralPath uses and no Node or
 * PostgreSQL version floors, while the tree it was supposedly built from had 733
 * lines, sixteen -LiteralPath uses and both floors. Both stamped
 * `powershell-parsed-2026-09-12b`, so the square-bracket install dead end and the
 * missing version floor were still in the deliverable and /api/health said
 * everything was fine.
 *
 * This project already knows the shape of that failure: "most 'it is not working'
 * reports have been a stale server". A stale PACKAGE is the same thing one level
 * up, and it is worse, because a stale server is fixed by restarting it and a
 * stale package is only fixed by noticing.
 *
 * So the delivery gets a second identifier that nobody types.
 *
 * ============================== HOW IT WORKS =================================
 *
 * Packaging writes two files into the archive (and a copy of each into the repo,
 * for the same reason vendor-manifest.json keeps one, so the release check can
 * read what the last package contained without unzipping it):
 *
 *   build-manifest.txt   one line per shipped file, `<sha256>  <relative path>`,
 *                        sorted, in exactly the format `sha256sum -c` reads.
 *   build-id.json        the small human-readable card: the identity, the file
 *                        count, the APP_BUILD that was stamped on it, and
 *                        whether the shipped scripts were signed.
 *
 * The identity is simply the SHA-256 of build-manifest.txt, shortened to twelve
 * hex characters. That definition was chosen because it can be checked by hand
 * with no tooling at all: hash one text file and compare twelve characters. A
 * scheme nobody can verify on a support call is a scheme nobody trusts.
 *
 * ============ WHICH FILES COUNT, AND WHY THE LIST HAS ONE AUTHOR ============
 *
 * The file list is NOT written here and NOT written twice. Packaging enumerates
 * the finished archive and hands that list in. So "which files count" is
 * answered by "what actually shipped", and there is no second copy of the zip's
 * exclusion rules sitting in this file waiting to drift out of step with them.
 *
 * Four things are held out of the list, each because including it would make the
 * identity non-deterministic or self-referential. Packaging names them; they are
 * repeated here so a reader of this file knows what the number does not cover:
 *
 *   node_modules/      Nine thousand files whose only author is `npm ci`. Their
 *                      identity is the LOCK FILES, and those ARE hashed. The
 *                      installed tree is separately proved by vendor-manifest.json
 *                      (count, bytes and a require() probe), and hashing it here
 *                      would make the id depend on which npm version ran.
 *   SBOM.json          Written by packaging, carries a generatedAt timestamp.
 *   vendor-manifest.json  Likewise.
 *   build-id.json and build-manifest.txt   A manifest cannot contain its own hash.
 *
 * Everything else that ships is in: the PowerShell and .bat install path, every
 * source file, the pre-built server and website, the migrations and seeds, the
 * documents. Packaging hashes only files it does not itself write, which is what
 * makes two runs over an unchanged tree produce the same twelve characters.
 *
 * =============================== WHAT IT MISSES ==============================
 *
 * It answers "has anything that shipped changed", not "is anything missing that
 * should have shipped". A file that has never been in a package cannot be absent
 * from a manifest that was built from the package. That question already has an
 * owner: the required-contents assertions in package.sh, which name the files a
 * delivery is not allowed to be without. Do not move that job here.
 * ===========================================================================*/
'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const IDENTITY_FILE = 'build-id.json';
const MANIFEST_FILE = 'build-manifest.txt';
// Twelve hex characters is 48 bits. It is short enough to read aloud down a
// phone line and to fit in a screenshot of /api/health, and long enough that two
// LGERP builds colliding is not a thing that happens. The full 64 characters are
// in build-id.json for anyone who wants them.
const ID_LENGTH = 12;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** The identity of a manifest: its full hash, and the short form people quote. */
function identityOf(manifestText) {
  const full = sha256(Buffer.from(manifestText, 'utf8'));
  return { sha256: full, id: full.slice(0, ID_LENGTH) };
}

/**
 * Build the manifest text for `relPaths` (relative to `root`).
 *
 * Sorted by comparing the paths AS BYTES rather than with the default JavaScript
 * comparator, because the default one orders by UTF-16 code unit and `sort` on
 * the machines that read this file orders by byte. Two orderings would give two
 * different hashes for the same tree, and would stop `LC_ALL=C sort` and
 * `sha256sum -c` from lining up with this file, which is the whole reason the
 * format is what it is.
 */
function manifestFor(root, relPaths) {
  const sorted = relPaths.slice().sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  let out = '';
  for (const rel of sorted) out += sha256(fs.readFileSync(path.join(root, rel))) + '  ' + rel + '\n';
  return out;
}

/** Parse `<sha256>  <path>` lines back into entries. */
function parseManifest(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const at = line.indexOf('  ');
    if (at < 0) continue;
    entries.push({ sha256: line.slice(0, at), path: line.slice(at + 2) });
  }
  return entries;
}

/**
 * Re-hash everything the manifest names, under `root`, and say whether this copy
 * is still the copy that was packaged.
 *
 * `skipSuffix` exists for exactly one caller: packaging compares the archive
 * against the repo it was built from, and when a code-signing certificate is
 * configured the archive's .ps1 files have had a signature block appended AFTER
 * they were copied out of the repo. Those two are then legitimately different
 * bytes. Nothing else may use it, and it defaults to nothing.
 */
function verify(root, skipSuffix) {
  const manifestPath = path.join(root, MANIFEST_FILE);
  const identityPath = path.join(root, IDENTITY_FILE);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(identityPath)) {
    return { ok: false, unpackaged: true, reason: 'no ' + MANIFEST_FILE + ' or ' + IDENTITY_FILE + ' here, so this copy has never been packaged', missing: [], changed: [], checked: 0 };
  }
  const text = fs.readFileSync(manifestPath, 'utf8');
  const card = JSON.parse(fs.readFileSync(identityPath, 'utf8'));
  const recorded = identityOf(text);

  // First: do the two files agree with each other? A build-id.json edited by hand
  // to say what somebody wished were true is the one way this scheme could lie,
  // and it costs one hash to rule out.
  if (card.id !== recorded.id) {
    return { ok: false, unpackaged: false, reason: IDENTITY_FILE + ' says ' + card.id + ' but ' + MANIFEST_FILE + ' hashes to ' + recorded.id + '. One of the two has been edited.', missing: [], changed: [], checked: 0, recordedId: card.id, actualId: recorded.id };
  }

  const missing = [], changed = [];
  let checked = 0;
  for (const e of parseManifest(text)) {
    if (skipSuffix && e.path.endsWith(skipSuffix)) continue;
    const abs = path.join(root, e.path);
    let buf;
    try { buf = fs.readFileSync(abs); } catch { missing.push(e.path); continue; }
    checked++;
    if (sha256(buf) !== e.sha256) changed.push(e.path);
  }
  return {
    ok: missing.length === 0 && changed.length === 0,
    unpackaged: false, reason: '', missing, changed, checked,
    recordedId: card.id, actualId: recorded.id, apiBuild: card.apiBuild || null,
  };
}

/** Read the identity card, or null when this copy has never been packaged. */
function read(root) {
  const p = path.join(root, IDENTITY_FILE);
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

module.exports = { IDENTITY_FILE, MANIFEST_FILE, ID_LENGTH, identityOf, manifestFor, parseManifest, verify, read };

// -----------------------------------------------------------------------------
// Command line.
// -----------------------------------------------------------------------------
if (require.main === module) {
  const argv = process.argv.slice(2);
  // Default root is the folder this file's folder sits in, i.e. the install root,
  // so the tool works from anywhere without being told where it is. The value
  // that follows --skip-suffix is skipped when looking for the root: `.ps1` does
  // not begin with two dashes and would otherwise be mistaken for a directory.
  const skipAt = argv.indexOf('--skip-suffix');
  const rootArg = argv.find((a, i) => !a.startsWith('--') && !(skipAt > -1 && i === skipAt + 1));
  const root = path.resolve(rootArg || path.join(__dirname, '..'));

  if (argv[0] === '--write') {
    // --write <extractRoot> <listFile> <apiBuild> <signState> [repoCopyRoot]
    //
    // Packaging only. <listFile> holds one relative path per line, already
    // filtered to what shipped; see the note above about why the list is not
    // computed here.
    const [, extractRoot, listFile, apiBuild, signState, repoCopyRoot] = argv;
    const rels = fs.readFileSync(listFile, 'utf8').split('\n').filter(Boolean);
    const text = manifestFor(extractRoot, rels);
    const ident = identityOf(text);
    let bytes = 0;
    for (const rel of rels) bytes += fs.statSync(path.join(extractRoot, rel)).size;

    // -------------------------------------------------------------------------
    // THE STAMP COLLISION GUARD, and the reason this whole file exists.
    //
    // If the last package this repo produced had DIFFERENT content but the SAME
    // APP_BUILD, then two distinct deliveries are about to be indistinguishable
    // from a screenshot of /api/health. That is precisely the failure that put
    // a 543-line setup-windows.ps1 in a customer's hands under a stamp that
    // said it was the 733-line one. Refuse.
    //
    // There is deliberately no override. The fix takes two seconds (bump
    // APP_BUILD in apps/api/src/version.ts, which the standing release
    // instruction already requires on every delivery) and an override is how a
    // rule like this quietly stops applying.
    // -------------------------------------------------------------------------
    const previous = repoCopyRoot ? read(repoCopyRoot) : null;
    if (previous && previous.id !== ident.id && previous.apiBuild === apiBuild) {
      console.error('ERROR: the content of this package differs from the last one, but APP_BUILD has not changed.');
      console.error('       last package: ' + previous.id + '  stamped ' + previous.apiBuild);
      console.error('       this package: ' + ident.id + '  stamped ' + apiBuild);
      console.error('       Two different deliveries would be indistinguishable at /api/health, which is exactly');
      console.error('       how a 543-line setup-windows.ps1 shipped under a stamp that said it was the 733-line');
      console.error('       one. Bump APP_BUILD in apps/api/src/version.ts and package again.');
      process.exit(1);
    }

    const card = {
      note: 'Written by package.sh. The identity of what is in this copy of LGERP. Do not hand-edit: build-manifest.txt is hashed to produce `id`, and db/buildid.js --verify checks the two against each other.',
      id: ident.id,
      manifestSha256: ident.sha256,
      apiBuild,
      files: rels.length,
      bytes,
      scripts: signState,
      // A timestamp is recorded because a human reading this card wants to know
      // when, but it is NOT part of the identity: `id` is the hash of
      // build-manifest.txt alone, so two builds of an unchanged tree an hour
      // apart still produce the same twelve characters.
      packagedAt: new Date().toISOString(),
    };
    const json = JSON.stringify(card, null, 2) + '\n';
    for (const dir of [extractRoot, repoCopyRoot].filter(Boolean)) {
      fs.writeFileSync(path.join(dir, MANIFEST_FILE), text);
      fs.writeFileSync(path.join(dir, IDENTITY_FILE), json);
    }
    console.log(ident.id + ' ' + rels.length + ' ' + bytes);
    process.exit(0);
  }

  if (argv.includes('--verify')) {
    const r = verify(root, skipAt > -1 ? argv[skipAt + 1] : undefined);
    if (r.unpackaged) { console.error('This copy has never been packaged: ' + r.reason); process.exit(2); }
    if (r.reason) { console.error('ERROR: ' + r.reason); process.exit(1); }
    if (r.ok) {
      console.log('OK: ' + root);
      console.log('    content identity ' + r.recordedId + ', stamped ' + r.apiBuild + ', ' + r.checked + ' files re-hashed and every one matches.');
      process.exit(0);
    }
    console.error('MISMATCH: ' + root + ' is not the copy that was packaged as ' + r.recordedId + ' (stamped ' + r.apiBuild + ').');
    for (const p of r.changed) console.error('  changed: ' + p);
    for (const p of r.missing) console.error('  missing: ' + p);
    console.error('  ' + r.changed.length + ' changed, ' + r.missing.length + ' missing, out of ' + (r.checked + r.missing.length) + '.');
    process.exit(1);
  }

  const card = read(root);
  if (!card) { console.error('No ' + IDENTITY_FILE + ' in ' + root + '. This copy has never been packaged.'); process.exit(2); }
  console.log('LGERP content identity : ' + card.id);
  console.log('APP_BUILD stamped on it: ' + card.apiBuild);
  console.log('Files covered          : ' + card.files + ' (' + (card.bytes / 1048576).toFixed(1) + ' MB)');
  console.log('Shipped scripts        : ' + card.scripts);
  console.log('Packaged at            : ' + card.packagedAt);
  console.log('');
  console.log('Run `node db/buildid.js --verify` to re-hash every one of those files and prove');
  console.log('this copy still is what that identity says it is.');
}
