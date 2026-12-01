#!/usr/bin/env bash
# =============================================================================
# LGERP packaging — produces LGERP.zip for delivery.
#
# CRITICAL: the archive MUST contain a single top-level folder called `lgerp/`
# so that when the user unzips it they get ONE folder, not a scatter of loose
# files. This is achieved by zipping from the PARENT directory and naming the
# `lgerp` folder, never by `cd`-ing into the folder and zipping `.`.
#
# `shots/` and `design/` are DEVELOPMENT artefacts — review screenshots and HTML
# mockups. Nothing in the product references them, no launcher or document links
# to them, and a council has no use for 23 MB of pictures of somebody else's demo
# data sitting in their install folder. They stay in the repo; they do not ship.
#
# The package INCLUDES the pre-built `dist` for both api and web (Setup fails
# with "pre-built server is missing" otherwise) and EXCLUDES git and local
# env/log files.
#
# -----------------------------------------------------------------------------
# WHY THE PACKAGE NOW CARRIES node_modules
# -----------------------------------------------------------------------------
# It used to exclude them, and Setup ran `npm install` three times to make up the
# difference. That made two promises untrue at once:
#
#   1. "Works offline." A council PC on an air-gapped network — which is most of
#      them, for the machine that holds the rates register — failed at step one
#      of Setup with ETIMEDOUT and could not be installed at all.
#
#   2. "You are running the software we tested." Setup DELETED package-lock.json
#      before installing, so the versions that landed were whatever the registry
#      served that morning. The tree that passed the release gate here and the
#      tree that ran at the council were, in general, different software.
#
# So packaging now BUILDS the production dependency trees itself, from the
# committed lock files, and ships them. Setup installs nothing. The install is
# instant, it works with the network cable out, and what a council runs is
# byte-for-byte what passed the gate.
#
# This is only safe because every production dependency of `db` and `apps/api`
# is pure JavaScript: no `.node` binaries, no node-gyp, no platform-constrained
# packages. That is not taken on trust — `verify_pure_js` below re-proves it on
# every single package run, so the day somebody adds a native dependency,
# packaging fails here rather than a council discovering it.
#
# The `apps/web` and `apps/mobile` trees are deliberately NOT vendored: both ship
# pre-built (`dist`), and their servers (`serve.cjs`, `port-guard.cjs`) use only
# Node built-ins. Vendoring their dev toolchains would add hundreds of megabytes
# that nothing on the council's PC would ever load.
#
# `service/` is not vendored either, because it has no dependencies at all any
# more. It used to carry `node-windows`, and that is the reason the
# "no Windows executables" assertion at the bottom of this file exists — read it.
#
# Usage:  bash package.sh   (run from anywhere; paths are resolved absolutely)
# Output: <repo-parent>/LGERP.zip
# =============================================================================
set -euo pipefail

# Resolve the repo dir (the folder this script lives in) and its parent.
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FOLDER="$(basename "$REPO_DIR")"          # normally "lgerp"
PARENT="$(dirname "$REPO_DIR")"
OUT="$PARENT/LGERP.zip"

# Guard: dist must be present, or the delivered package can't run.
[ -f "$REPO_DIR/apps/api/dist/main.js" ]   || { echo "ERROR: apps/api/dist/main.js missing — build the API first (npm run build)."; exit 1; }
[ -f "$REPO_DIR/apps/web/dist/index.html" ] || { echo "ERROR: apps/web/dist/index.html missing — build the web app first (npm run build)."; exit 1; }

# The trees we vendor, as "<path-inside-repo>:<label>".
#
# `service` used to be on this list, for the single package `node-windows`. It is
# gone: see the "no Windows executables" check near the end of this file for the
# customer download that got deleted by antivirus because of what that package
# vendors. service/ is now plain Node standard-library JavaScript with no
# package.json at all, so there is nothing to build and nothing to vendor.
VENDOR_TREES=("db:database tools" "apps/api:server")

# Staging root. The production trees are built HERE, never in the working repo:
# apps/api/node_modules in the repo contains the dev toolchain that builds the
# product, and packaging must not destroy the thing that made the build.
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/lgerp-package.XXXXXX")"
# SCAN is the scratch extract the content checks near the end use. It is named
# here so the trap cleans it up even if one of those checks exits.
SCAN=""
trap 'rm -rf "$STAGE" ${SCAN:+"$SCAN"}' EXIT

# -----------------------------------------------------------------------------
# verify_pure_js — the premise this whole design rests on, re-checked every time.
#
# A vendored tree only works on a council's Windows PC because nothing in it is
# compiled for the machine that built it. Three things would break that, and all
# three are cheap to look for:
#   * a compiled addon (*.node) — wrong architecture on the target;
#   * a build descriptor (binding.gyp / *.gyp) — means an addon is built on
#     install, which a vendored tree never does;
#   * a symlink — npm makes them in node_modules/.bin, and a symlink inside a
#     zip is a real problem on Windows (see the .bin note further down).
# Anything found here is a hard stop, with the offending path printed.
# -----------------------------------------------------------------------------
verify_pure_js() {
  local dir="$1" label="$2" hits
  hits="$(find "$dir" \( -name '*.node' -o -name '*.gyp' -o -name 'binding.gyp' \) -print -quit)"
  [ -z "$hits" ] || { echo "ERROR: $label has a NATIVE dependency ($hits)."; echo "       A vendored tree cannot ship native binaries — they are built for the packaging machine, not for Windows."; exit 1; }
  hits="$(find "$dir" -type l -print -quit)"
  [ -z "$hits" ] || { echo "ERROR: $label still contains a symlink ($hits) — it must be removed before packaging."; exit 1; }
}

echo "Building production dependency trees (this is what the council will run)…"
for spec in "${VENDOR_TREES[@]}"; do
  rel="${spec%%:*}"
  src="$REPO_DIR/$rel"
  dst="$STAGE/$FOLDER/$rel"
  [ -f "$src/package.json" ]      || { echo "ERROR: $rel/package.json missing."; exit 1; }
  # A lock file is not optional any more. Without one there is no such thing as
  # "the tree we tested" — npm resolves fresh every run and the delivered zip
  # stops being reproducible. `npm ci` refuses to run without one, which is the
  # behaviour we want.
  [ -f "$src/package-lock.json" ] || { echo "ERROR: $rel/package-lock.json missing — run 'npm install --package-lock-only' in $rel and keep the result."; exit 1; }

  mkdir -p "$dst"
  cp "$src/package.json" "$src/package-lock.json" "$dst/"
  (
    cd "$dst"
    # --omit=dev       : runtime packages only (the product ships pre-built).
    # --ignore-scripts : nothing in a vendored tree should run an install hook —
    #                    the one hook here (@nestjs/core's opencollective banner)
    #                    reaches for the network and contributes nothing.
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null 2>&1 \
      || { echo "ERROR: 'npm ci --omit=dev' failed in $rel — the lock file and package.json disagree, or the registry is unreachable."; exit 1; }
  )

  # ---------------------------------------------------------------------------
  # node_modules/.bin — delete it, on purpose.
  #
  # npm fills .bin with SYMLINKS to command-line entry points (mammoth, qrcode,
  # mime…). None of them are ever executed by this product: the server runs as
  # `node dist/main.js` and the database tools as `node run.js`. Shipping them
  # buys nothing and costs a genuine Windows problem, because what a symlink
  # becomes on the far side of a zip depends on the tool and on the privileges of
  # whoever double-clicks it: `zip` without -y stores a COPY of the target (so
  # .bin quietly becomes five duplicate files), `zip -y` stores a real symlink
  # entry, and Windows Explorer's built-in extractor cannot create symlinks
  # without Developer Mode or elevation — it writes a junk file containing the
  # link text, or fails the extract outright. Deleting the directory removes the
  # question rather than relying on a zip flag's default behaviour to keep
  # answering it correctly. verify_pure_js then proves no symlink survived.
  # ---------------------------------------------------------------------------
  rm -rf "$dst/node_modules/.bin"

  # ---------------------------------------------------------------------------
  # Prune what a prebuilt CommonJS server provably never loads.
  #
  # Vendoring the production tree is what makes an offline install possible, but
  # it also means a council downloads whatever npm chose to publish — and what
  # npm publishes is aimed at every consumer at once: TypeScript declarations for
  # people compiling against the library, UMD bundles for browsers, ES-module
  # duplicates of every file for bundlers, and the original sources beside the
  # built output. This server is compiled ahead of time and runs as CommonJS
  # under Node, so it loads exactly one of those and carries the rest as freight.
  # Removing it took the trees from 62 MB to 28 MB — more than half.
  #
  # Only provably-dead weight is removed, and only by category:
  #   *.d.ts / *.map  — declarations and source maps; nothing reads them at run time
  #   docs and tests  — a package's own README, changelog and test suite
  #   bundles/esm*    — browser and ES-module builds of packages whose CommonJS
  #                     build is what `require` resolves in Node
  #   rxjs/src        — the TypeScript sources beside the compiled dist
  #
  # The safety rail is below and it is not decoration: after pruning, EVERY direct
  # dependency is require()d out of the pruned tree. If a prune ever removes
  # something that is actually loaded, the package build fails here — on this
  # machine, loudly — rather than on a council's PC, offline, with no repair path.
  # That last sentence is the whole reason the check exists.
  # ---------------------------------------------------------------------------
  # '*.map' rather than '*.js.map': the narrower glob left every .cjs.map,
  # .mjs.map and .min.map behind, so five source maps shipped to councils in a
  # tree whose whole justification is that nothing in it is read at run time.
  find "$dst/node_modules" \( -name '*.d.ts' -o -name '*.map' \) -delete
  # THE LICENCE TEXT STAYS. MIT, BSD and Apache-2.0 all require their notice to
  # travel with a redistribution, and this tree IS a redistribution: it goes out
  # in LGERP.zip to every council. Sweeping '*.md' and '*.txt' took LICENSE.md,
  # LICENSE.txt, COPYING.txt and NOTICE.txt out with the changelogs, which left
  # the archive shipping SBOM.json - a required content precisely so a council
  # can answer "what third-party code is in this?" - beside third-party code
  # whose terms had been deleted.
  find "$dst/node_modules" \( -iname '*.md' -o -iname '*.txt' -o -iname 'AUTHORS' -o -iname 'CHANGELOG*' \) \
       ! -iname 'LICENSE*' ! -iname 'LICENCE*' ! -iname 'COPYING*' ! -iname 'NOTICE*' -delete
  find "$dst/node_modules" -type d \( -name test -o -name tests -o -name __tests__ -o -name spec \
       -o -name docs -o -name example -o -name examples \) -prune -exec rm -rf {} + 2>/dev/null || true
  rm -rf "$dst/node_modules/class-validator/bundles" \
         "$dst/node_modules/class-validator/esm5" \
         "$dst/node_modules/class-validator/esm2015" \
         "$dst/node_modules/class-validator/types"
  rm -rf "$dst/node_modules/libphonenumber-js/bundle" \
         "$dst/node_modules/libphonenumber-js/es6" \
         "$dst/node_modules/libphonenumber-js/es6-modern"
  rm -rf "$dst/node_modules/rxjs/src" \
         "$dst/node_modules/rxjs/dist/esm" \
         "$dst/node_modules/rxjs/dist/esm5" \
         "$dst/node_modules/rxjs/dist/types"

  # The safety rail. Every direct dependency must still load from the pruned tree.
  node -e '
    const fs = require("fs"), path = require("path");
    const root = process.argv[1], rel = process.argv[2];
    const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies || {});
    const broken = [];
    for (const d of deps) {
      // Two different questions, and only the first one is ours.
      //   1. Is the package still THERE and resolvable? A prune that removed a
      //      file `require` needs shows up here as MODULE_NOT_FOUND.
      //   2. Does it run on THIS machine? A package that throws on load for its
      //      own reasons — a platform check, a missing runtime option — has
      //      still proved it was found and read, which is the opposite of a
      //      prune problem. Treating that as a failure would block every package
      //      build on this Linux container for a package that is fine.
      let entry;
      try { entry = require.resolve(d, { paths: [root] }); }
      catch (e) { broken.push(d + " (not resolvable: " + String((e && e.message) || e).split("\n")[0] + ")"); continue; }
      try { require(entry); }
      catch (e) {
        const msg = String((e && e.message) || e);
        if (/Cannot find module|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND/.test(msg)) {
          broken.push(d + " (loads, but something it requires is missing: " + msg.split("\n")[0] + ")");
        }
        // Any other error means the package was found and executed far enough to
        // object on its own terms. Not a packaging problem.
      }
    }
    if (broken.length) {
      console.error("ERROR: pruning broke these dependencies in " + rel + ":\n  " + broken.join("\n  "));
      process.exit(1);
    }
  ' "$dst" "$rel" || exit 1

  verify_pure_js "$dst/node_modules" "$rel"

  n_pkg="$(find "$dst/node_modules" -mindepth 1 -maxdepth 2 -name package.json | wc -l)"
  echo "  $rel: $n_pkg packages, $(du -sh "$dst/node_modules" | cut -f1)"
done

# -----------------------------------------------------------------------------
# The install-time completeness manifest.
#
# The failure this defends against is a TRUNCATED DOWNLOAD or a PARTIAL EXTRACT —
# a zip that stopped at 80%, an antivirus that quarantined a file, an extractor
# that gave up on a long path. Left undetected, that surfaces as
# MODULE_NOT_FOUND in the middle of the council's first real request, which is a
# terrible place to learn that the copy is broken.
#
# So: file count and total bytes per tree, plus the list of packages that must be
# require()-able. It is deliberately NOT a checksum of every file — this is a
# completeness check, not a tamper check, and hashing 9,000 files on a council's
# PC would add real time to Setup to defend against a threat that a hash stored
# alongside the files does not defend against anyway. Count and size catch every
# truncation and every missing file for the price of a directory walk, and the
# require() probe proves the tree does not merely exist but loads.
# -----------------------------------------------------------------------------
# The software bill of materials, generated offline from the shipped lock files.
# See db/sbom.js for why it is generated here rather than fetched, and why
# `npm audit` is deliberately NOT run in the gate.
echo "Writing the software bill of materials…"
node "$REPO_DIR/db/sbom.js" || { echo "ERROR: could not generate SBOM.json."; exit 1; }

echo "Writing the vendored-tree manifest…"
node - "$STAGE/$FOLDER" "$REPO_DIR" <<'NODE'
const fs = require('fs'), path = require('path');
const [stageRoot, repoRoot] = process.argv.slice(2);
const trees = ['db', 'apps/api'];
const walk = (dir) => {
  let files = 0, bytes = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = walk(p); files += r.files; bytes += r.bytes; }
    else if (e.isFile()) { files++; bytes += fs.statSync(p).size; }
  }
  return { files, bytes };
};
const manifest = {
  note: 'Written by package.sh. Setup checks this before trusting the vendored node_modules. Do not hand-edit.',
  generatedAt: new Date().toISOString(),
  builtWithNode: process.version,
  trees: trees.map((rel) => {
    const nm = path.join(stageRoot, rel, 'node_modules');
    const { files, bytes } = walk(nm);
    const pkg = JSON.parse(fs.readFileSync(path.join(stageRoot, rel, 'package.json'), 'utf8'));
    return {
      path: rel + '/node_modules',
      packages: fs.readdirSync(nm).filter((d) => !d.startsWith('.')).length,
      files, bytes,
      // Every DIRECT production dependency, so Setup can prove the tree loads
      // rather than merely that it is the right size.
      requires: Object.keys(pkg.dependencies || {}).sort(),
    };
  }),
};
const json = JSON.stringify(manifest, null, 2) + '\n';
fs.writeFileSync(path.join(stageRoot, 'vendor-manifest.json'), json);
// Keep a copy in the repo as well, so the release check can read what the last
// package actually contained without unzipping it.
fs.writeFileSync(path.join(repoRoot, 'vendor-manifest.json'), json);
for (const t of manifest.trees) console.log(`  ${t.path}: ${t.packages} packages, ${t.files} files, ${(t.bytes / 1048576).toFixed(1)} MB`);
NODE

rm -f "$OUT"

# =============================================================================
# WHICH node_modules ARE DEPENDENCY TREES, AND WHICH ONLY LOOK LIKE ONE.
#
# This used to be three globs: */node_modules/*, node_modules/*, */*/node_modules/*.
# zip's wildcards SPAN directory separators, so "lgerp/*/*/node_modules/*" also
# matched
#
#     lgerp/apps/mobile/dist/assets/node_modules/@expo/vector-icons/…/Ionicons.ttf
#
# with the second * swallowing "mobile/dist/assets". That is not a dependency
# tree. It is the EXPORTED RESIDENT APP: Expo keeps an exported asset at the path
# it was imported from, so every icon font and every bundled image in the
# resident PWA lives under a folder called node_modules and every one of them was
# being stripped out of the deliverable.
#
# The symptom was the whole resident app drawn with empty squares where its icons
# should be, on a build whose own file-hash verification passed — because the
# verification checks that the files which SHIPPED are unaltered, and these had
# never shipped at all. It cannot see a file that was excluded before the
# manifest was written. That is what the new release-gate assertion below is for.
#
# So the exclusions are no longer guessed from the shape of a path. A directory
# called node_modules is a dependency tree when there is a package.json BESIDE
# it, which is true of every real one and of none of Expo's exported assets.
# =============================================================================
# =============================================================================
# BUILD 54 (Changes v17): WHAT THE API READS BESIDE ITS BUILD TRAVELS WITH IT
#
# A server that runs the API in a container builds it from apps/api alone, so
# anything the API reads must be inside apps/api. The list of the product's
# wording (apps/api/i18n) and the award packs already are; the user manuals
# live in docs/manuals, so a copy is put in apps/api/docs/manuals here, fresh on
# every package. A package without the wording list is refused outright: that is
# the "nothing to translate" a council saw on its server.
# =============================================================================
[ -s "$REPO_DIR/apps/api/i18n/catalogue.json" ] || { echo "PACKAGE REFUSED: apps/api/i18n/catalogue.json is missing (run node db/gen-i18n-catalogue.js)."; exit 1; }
[ -d "$REPO_DIR/apps/api/award-packs" ] || { echo "PACKAGE REFUSED: apps/api/award-packs is missing."; exit 1; }
rm -rf "$REPO_DIR/apps/api/docs/manuals"
mkdir -p "$REPO_DIR/apps/api/docs/manuals"
cp "$REPO_DIR"/docs/manuals/*.md "$REPO_DIR/apps/api/docs/manuals/"
for need in i18n award-packs docs; do
  grep -q "COPY --from=build /app/$need" "$REPO_DIR/apps/api/Dockerfile" || { echo "PACKAGE REFUSED: apps/api/Dockerfile does not copy $need into the running image."; exit 1; }
done

cd "$PARENT"
NM_EXCLUDES=()
while IFS= read -r nm; do
  parent_dir="$(dirname "$nm")"
  if [ -f "$parent_dir/package.json" ]; then
    NM_EXCLUDES+=(-x "$nm/*")
  else
    echo "  keeping $nm (no package.json beside it: exported assets, not a dependency tree)"
  fi
done < <(find "$FOLDER" -type d -name node_modules -prune -print | sort)
# `set -u` treats an empty array as unset on bash before 4.4, and a tree with no
# node_modules at all is a legitimate state (a clean checkout). One harmless
# placeholder keeps the expansion non-empty without excluding anything real.
[ ${#NM_EXCLUDES[@]} -eq 0 ] && NM_EXCLUDES=(-x "$FOLDER/.no-such-path-placeholder/*")

# --- Pass 1: the repo itself, still WITHOUT any node_modules -------------------
# Zip from the PARENT, naming the folder, so the archive nests under "$FOLDER/".
zip -r -q "$OUT" "$FOLDER" \
  "${NM_EXCLUDES[@]}" \
  -x "$FOLDER/*/.git/*" -x "$FOLDER/.git/*" \
  -x "$FOLDER/*.log" -x "$FOLDER/.env" -x "$FOLDER/*/.env" \
  -x "$FOLDER/*/.runtime-port" -x "$FOLDER/*/*/.runtime-port" \
  -x "$FOLDER/*/dist/*.map" \
  -x "$FOLDER/*/.expo/*" -x "$FOLDER/apps/mobile/.expo/*" \
  -x "$FOLDER/.claude/*" -x "$FOLDER/.github/*" -x "$FOLDER/.gitattributes" \
  -x "$FOLDER/apps/mobile/native-build/*" \
  -x "$FOLDER/shots/*" \
  -x "$FOLDER/design/*" \
  -x "$FOLDER/local-config.ps1" \
  -x "$FOLDER/local-config-test.ps1" \
  -x "$FOLDER/local-config-training.ps1" \
  -x "$FOLDER/local-network.ps1" \
  -x "$FOLDER/certs/*" \
  -x "$FOLDER/logs/*" \
  -x "$FOLDER/db/.seed-backup-preclean/*" \
  -x "$FOLDER/backups/*"

# --- Pass 2: append the freshly-built production trees + the manifest ----------
# Appending from the staging root keeps the paths right ("$FOLDER/db/node_modules/…")
# without copying the whole repo anywhere.
cd "$STAGE"
zip -r -q "$OUT" "$FOLDER/vendor-manifest.json"
for spec in "${VENDOR_TREES[@]}"; do
  zip -r -q "$OUT" "$FOLDER/${spec%%:*}/node_modules"
done

# =============================================================================
# OPTIONAL: AUTHENTICODE-SIGN THE SHIPPED POWERSHELL SCRIPTS.
#
# Read this before deciding it is broken because it printed "OFF".
#
# WHAT CAN AND CANNOT BE SIGNED HERE. A .zip cannot carry an Authenticode
# signature at all: signtool has no subject-interface handler for one, and
# Microsoft's own answer to "can I sign a zip" is that it cannot be done. So
# there is no version of this step that signs LGERP.zip itself. What CAN be
# signed is the PowerShell inside it, because a .ps1 carries its signature in a
# trailing comment block that Windows PowerShell reads on every run. That is the
# entire addressable surface: the archive contains no .exe and no .dll (two
# checks further down make sure of it), so the scripts are the only signable
# artefact in the delivery.
#
# WHAT IT WOULD AND WOULD NOT HAVE FIXED. It would NOT have saved the customer
# download that Defender deleted as Trojan:Win32/MalUri.A!cl. That verdict was
# reached on the CONTENT of the archive, a generic service wrapper sitting next
# to a privilege-elevation binary, and signed scripts beside those binaries
# would have changed nothing about it. Signing is worth doing for different
# reasons: a council SOE can then run the installer without an execution-policy
# exception, Microsoft's analysts get a stable publisher identity if a future
# detection ever has to be disputed, and a tampered script fails instead of
# running. Do not sell it internally as antivirus insurance. CODE-SIGNING.md is
# deliberately sceptical about what the money buys.
#
# WHY IT IS A DELEGATED COMMAND RATHER THAN A SIGNTOOL CALL. Signing needs the
# private key, and since 1 June 2023 the CA/Browser Forum has required every
# code-signing key, OV as well as EV, to live on a FIPS 140-2 Level 2 token or
# in a cloud HSM. There is therefore no key on this Linux packaging box and
# there never will be one. LGERP_SIGN_CMD is the seam: point it at whatever
# holds the key (a Windows host running Set-AuthenticodeSignature, signtool with
# the Azure Artifact Signing dlib, an osslsigncode wrapper) and packaging is
# otherwise unchanged.
#
#   LGERP_SIGN_CMD  a command run once per file as: $LGERP_SIGN_CMD <path>
#                   It must sign the file IN PLACE and exit non-zero on failure.
#   LGERP_SIGN_ID   optional label for who is signing. Printed, and recorded in
#                   the checksum file, because it is what tells you six months
#                   later which certificate a given zip was signed with.
#
# The repo's own .ps1 files are never touched. Each is copied into the staging
# tree, signed there, and appended back over its entry in the archive, so a
# signing run leaves the working tree byte-for-byte as it found it and the ASCII
# check below keeps reading the originals.
#
# A signing step that quietly does nothing is worse than no signing step at all,
# because it converts "we are unsigned" into "we believe we are signed". So this
# one states which of the two states it is in on EVERY build, and when it is on
# it re-reads each file afterwards and fails the package if the signature block
# is not actually there.
# =============================================================================
# Ask the ARCHIVE what ships, not the repo: local-config.ps1, local-config-test.ps1
# and local-network.ps1 are excluded from the zip on purpose (database passwords,
# certificate password, signing secrets) and must never be enumerated here as
# things to sign.
SHIPPED_PS1="$(unzip -Z1 "$OUT" 2>/dev/null | grep '\.ps1$' | sort || true)"
N_PS1="$(printf '%s\n' "$SHIPPED_PS1" | grep -c '\.ps1$' || true)"
[ "$N_PS1" -ge 1 ] || { echo "ERROR: no .ps1 files in the archive. Every council installs with them; a package without them installs nothing."; exit 1; }

SIGNED_COUNT=0
if [ -z "${LGERP_SIGN_CMD:-}" ]; then
  SIGN_STATE="UNSIGNED (no code-signing certificate configured)"
  echo "SIGNING: OFF. No LGERP_SIGN_CMD is set, so the $N_PS1 shipped .ps1 files are UNSIGNED."
  echo "         This is the expected state until a code-signing certificate exists, and the"
  echo "         package is still shippable. See CODE-SIGNING.md for what changes when one does."
else
  echo "SIGNING: ON (LGERP_SIGN_CMD=$LGERP_SIGN_CMD). Signing $N_PS1 shipped .ps1 files${LGERP_SIGN_ID:+ as $LGERP_SIGN_ID}."
  command -v "${LGERP_SIGN_CMD%% *}" >/dev/null 2>&1 \
    || { echo "ERROR: LGERP_SIGN_CMD starts with '${LGERP_SIGN_CMD%% *}', which is not on PATH and is not an executable file."; exit 1; }
  SIGN_FAILED=""
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    src="$REPO_DIR/${rel#"$FOLDER/"}"
    dst="$STAGE/$rel"
    [ -f "$src" ] || { echo "ERROR: $rel is in the archive but $src is not on disk, so it cannot be signed."; exit 1; }
    mkdir -p "$(dirname "$dst")"
    cp "$src" "$dst"
    $LGERP_SIGN_CMD "$dst" >/dev/null 2>&1 \
      || { echo "ERROR: LGERP_SIGN_CMD failed on $rel. The archive has not been modified."; exit 1; }
    # Proof, not trust. Set-AuthenticodeSignature and signtool both append this
    # exact terminator to a .ps1; a command that exits 0 and signs nothing does not.
    if ! LC_ALL=C grep -q '^# SIG # End signature block' "$dst"; then
      SIGN_FAILED="$SIGN_FAILED $rel"
      continue
    fi
    # Replace the unsigned entry. `zip` updates a member of the same name, which
    # is the same mechanism pass 2 relies on.
    ( cd "$STAGE" && zip -q "$OUT" "$rel" )
    SIGNED_COUNT=$((SIGNED_COUNT + 1))
  done <<< "$SHIPPED_PS1"
  if [ -n "$SIGN_FAILED" ]; then
    echo "ERROR: LGERP_SIGN_CMD reported success but left no signature block in:"
    printf '         %s\n' $SIGN_FAILED
    echo "       A signing step that silently does nothing is exactly the failure this check exists"
    echo "       to catch. Fix the signing command; do not remove the check."
    exit 1
  fi
  [ "$SIGNED_COUNT" -eq "$N_PS1" ] \
    || { echo "ERROR: signed $SIGNED_COUNT of $N_PS1 shipped .ps1 files. A partly-signed package is worse than an unsigned one, because under a council's AllSigned policy the install stops halfway through."; exit 1; }
  SIGN_STATE="signed${LGERP_SIGN_ID:+ by $LGERP_SIGN_ID}"
  echo "SIGNING: signed and verified $SIGNED_COUNT of $N_PS1 shipped .ps1 files, signature block present in every one."
fi

# =============================================================================
# Verify the archive. Everything below reads the listing ONCE into a variable and
# greps the variable — never pipe `unzip -l` into `grep -q`, because grep's early
# exit SIGPIPEs unzip and under `set -o pipefail` that falsely reads as a failure.
# For the same reason every count uses grep -c, which never early-exits.
# =============================================================================
LISTING="$(unzip -l "$OUT")"
# zip_names — every file name in the archive listing, whole.
#
# `unzip -l` puts the name in column 4 AND ONWARDS, so `awk '{print $4}'` cuts a
# name at its first space: `my tool.exe` was tested as `my`, matched no
# executable extension, and passed the no-Windows-executables check below. The
# same truncation under-measured every path with a space against the 180-char
# Windows budget. Blanking the three fixed columns and printing what is left
# keeps the whole name.
zip_names() { printf '%s\n' "$LISTING" | awk 'NR>3 { $1=$2=$3=""; sub(/^ +/, ""); if ($0 != "") print }'; }

TOP=$(zip_names | grep -vE '^-+$' | cut -d/ -f1 | sort -u | grep -v '^$')
echo "Top-level entries in archive: $TOP"
[ "$(printf '%s\n' "$TOP" | wc -l)" -eq 1 ]                       || { echo "ERROR: archive has more than one top-level entry."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/apps/api/dist/main.js")" -ge 1 ]   || { echo "ERROR: api dist not in archive."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/apps/web/dist/index.html")" -ge 1 ] || { echo "ERROR: web dist not in archive."; exit 1; }

# The vendored trees must be in there, and they must be the ONLY node_modules —
# a stray apps/web/node_modules would add hundreds of MB of build toolchain that
# nothing on the council's PC ever loads.
for spec in "${VENDOR_TREES[@]}"; do
  rel="${spec%%:*}"
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/$rel/node_modules/")" -ge 1 ] || { echo "ERROR: vendored $rel/node_modules missing from archive."; exit 1; }
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/$rel/package-lock.json")" -ge 1 ] || { echo "ERROR: $rel/package-lock.json missing from archive — the delivered tree would not be reproducible."; exit 1; }
done
# Only TOP-LEVEL node_modules count here. npm legitimately nests a second copy of
# a package (apps/api/node_modules/mammoth/node_modules/…) whenever two
# dependencies want incompatible versions, so anything with node_modules already
# in its path is npm doing its job, not a stray tree.
#
# apps/mobile/dist/assets is the third allowed one and is NOT a dependency tree
# (nor is apps/MobileApp/dist/assets, the same export from the team's twin folder):
# Expo keeps an exported asset at the path it was imported from, so the resident
# app's icon fonts genuinely live under a folder called node_modules. Excluding
# it by its name is what shipped an entire app drawn in empty squares. See the
# note above the exclusion list.
UNEXPECTED_NM="$(printf '%s\n' "$LISTING" | grep -oE "$FOLDER/[^ ]*node_modules/" \
  | sed 's#/node_modules/$##' | sort -u \
  | grep -v 'node_modules' \
  | grep -vE "^$FOLDER/(db|apps/api|apps/mobile/dist/assets|apps/MobileApp/dist/assets)$" || true)"
[ -z "$UNEXPECTED_NM" ] || { echo "ERROR: unexpected node_modules in archive: $UNEXPECTED_NM"; exit 1; }

# -----------------------------------------------------------------------------
# THE RESIDENT APP MUST CARRY EVERY FILE IT ASKS FOR.
#
# Derived from the shipped bundle, never from a typed list: whatever asset paths
# the exported JavaScript references, those files have to be in the archive. A
# typed list would have to be remembered; this cannot be forgotten, because the
# bundle is the thing that does the asking.
#
# This exists because the fonts were missing for an entire release and nothing
# noticed. The file-hash identity check could not see it — it proves the files
# that SHIPPED are unaltered, and these had been excluded before the manifest was
# written, so as far as it was concerned the package was perfect. A resident
# opened the app and saw squares.
# -----------------------------------------------------------------------------
MOBILE_BUNDLE="$(ls "$REPO_DIR"/apps/mobile/dist/_expo/static/js/web/*.js 2>/dev/null | head -1 || true)"
if [ -n "$MOBILE_BUNDLE" ]; then
  MISSING_ASSETS=""
  # =========================================================================
  # AN EXPORTED ASSET REFERENCE STARTS AT "assets/". A LONGER PATH THAT MERELY
  # CONTAINS IT IS NOT ONE.
  #
  # Expo writes an exported asset into dist/assets and references it from the
  # bundle by a path relative to the export root, so the reference is always a
  # quoted string beginning `assets/`. The pattern used to match anywhere in a
  # string, and the difference is not academic: the app config is compiled into
  # the bundle, and when the per-council native icons had been generated it
  # carried
  #
  #     "icon":"…/apps/mobile/native-build/DEMO/assets/icon.png"
  #
  # whose tail is `assets/icon.png`. So this check demanded dist/assets/icon.png,
  # which the export never writes and the PWA never asks for, and refused to
  # build the deliverable over three files that do not exist and are not needed.
  # A check that invents a missing file costs a release exactly as surely as one
  # that misses a real one.
  #
  # Anchored on the opening QUOTE of the string, with the optional leading slash
  # Expo writes ("/assets/node_modules/…"), and the quote is then cut back off.
  # councils/resolve.cjs holds the other half: nothing absolute goes into the
  # config in the first place, so no shipped bundle names a path from the
  # machine that built it.
  # =========================================================================
  WANTED="$(grep -oE '"/?assets/[A-Za-z0-9._@/-]+\.(ttf|otf|woff2?|png|jpg|jpeg|svg|gif)' "$MOBILE_BUNDLE" \
            | sed -E 's|^"/?||' | sort -u)"
  WANTED_N="$(printf '%s\n' "$WANTED" | grep -c . || true)"
  # grep -c, never grep -q, for the reason written at the top of this section:
  # `grep -q` exits on its FIRST match, which SIGPIPEs the printf feeding it,
  # and under `set -o pipefail` that non-zero status reads as "not found". This
  # check was written with -q first and reported every single font as missing
  # from an archive that contained all of them — a check that cries wolf is
  # worth no more than one that stays silent, and costs a build each time.
  for a in $WANTED; do
    [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/apps/mobile/dist/$a")" -ge 1 ] \
      || MISSING_ASSETS="$MISSING_ASSETS $a"
  done
  [ -z "$MISSING_ASSETS" ] || {
    echo "ERROR: the resident app's own bundle asks for files the archive does not contain."
    echo "       Every icon that uses one of these renders as an empty square on the council's PC:"
    for a in $MISSING_ASSETS; do echo "         $a"; done
    exit 1
  }
  # A bundle that references NOTHING means the pattern above stopped matching
  # what Expo emits, and a check that silently passes is worse than no check.
  # The floor is 15 rather than 5 because the icon fonts alone are nineteen
  # files: the pattern is anchored now, so if Expo ever changes how it writes a
  # reference this is the check that has to notice, and a floor low enough to be
  # cleared by a handful of accidental matches would not.
  [ "$WANTED_N" -ge 15 ] || { echo "ERROR: found only $WANTED_N asset references in the resident bundle — the check no longer matches what Expo emits and is no longer protecting anything."; exit 1; }
  echo "Resident app assets: all $WANTED_N files its bundle references are in the archive."
fi

# No .bin — see the long note above. A symlink in a zip is a Windows problem.
[ "$(printf '%s\n' "$LISTING" | grep -c 'node_modules/\.bin/')" -eq 0 ] || { echo "ERROR: node_modules/.bin leaked into the archive (symlinks do not survive a Windows extract)."; exit 1; }

# -----------------------------------------------------------------------------
# NO WINDOWS EXECUTABLES. ANYWHERE. THIS ONE IS NOT A STYLE PREFERENCE.
#
# A council downloaded LGERP.zip and Windows Defender classified the archive as
# `Trojan:Win32/MalUri.A!cl`, severity Severe, "A threat or app was removed from
# this device" — and DELETED the file. The product never reached the customer.
#
# Nothing in the archive was malicious. `node-windows`, an ordinary npm package
# and a dependency of the old service installer, vendors three Windows binaries:
#
#     node-windows/bin/winsw/winsw.exe             a generic service wrapper
#     node-windows/bin/sudowin/sudo.exe            a privilege-elevation tool
#     node-windows/bin/sudowin/Sudowin.Common.dll
#
# All three are legitimate and widely used. It made no difference: a
# low-prevalence zip containing a privilege-elevation binary next to a tool that
# wraps an arbitrary executable as a Windows service is the exact shape that
# heuristic exists to catch, and it is not going to change its mind because we
# meant well. No council IT department whitelists a Severe detection to evaluate
# a product they have not bought.
#
# So the rule is now absolute and mechanical: LGERP ships JavaScript, SQL,
# documents and images, and NOT ONE executable or library for Windows. The
# service install was rebuilt on schtasks.exe, which is already part of every
# supported Windows and needs nothing vendored (see service/install-service.js
# and SERVICE.md).
#
# This check is what stops it coming back. The way it comes back is not somebody
# adding an .exe on purpose — it is somebody adding an ordinary npm dependency
# that happens to vendor a binary, six months from now, with no idea this ever
# happened. That build fails HERE, loudly, on this machine, instead of at a
# council's virus scanner.
#
# `.node` is already caught inside node_modules by verify_pure_js, and is listed
# again here because this check reads the finished archive — every file that
# ships, vendored or not — and the whole point is that there is one place that
# answers "is there a binary in the delivery" without qualification.
# -----------------------------------------------------------------------------
WINDOWS_BINARIES="$(zip_names \
  | grep -iE '\.(exe|dll|node|scr|com|msi|sys|cpl|ocx|ax|drv|efi|pif|msp|msix|appx)$' || true)"
if [ -n "$WINDOWS_BINARIES" ]; then
  echo "ERROR: the archive contains Windows executable code. It must not — an antivirus"
  echo "       deleted a customer's download of LGERP.zip over exactly this"
  echo "       (Trojan:Win32/MalUri.A!cl, Severe). Offending entries:"
  printf '         %s\n' $WINDOWS_BINARIES
  echo "       If a new dependency brought this in, remove the dependency. Do not"
  echo "       add an exception here — the exception is what the heuristic sees."
  exit 1
fi
echo "No Windows executables in the archive by NAME (no .exe/.dll/.node/.msi/.scr/.com and the rest)."

# -----------------------------------------------------------------------------
# …and now the same question asked of the BYTES, because a name is not evidence.
#
# The check above can only see what a file is called. An antivirus heuristic
# cannot: it reads the file. So a binary with no extension, or with an unfamiliar
# one, passed the name check and would still have been what got the customer's
# download deleted. Every Windows executable and DLL starts with the two bytes
# "MZ", whatever it is called, and that is what is looked for here.
#
# It reads the FINISHED ARCHIVE rather than the source trees, so it is asking
# about the file a council actually receives, and so it needs no second copy of
# the zip's exclusion list to stay in step with.
# -----------------------------------------------------------------------------
SCAN="$(mktemp -d "${TMPDIR:-/tmp}/lgerp-scan.XXXXXX")"
unzip -q "$OUT" -d "$SCAN"
PE_BY_MAGIC="$(find "$SCAN" -type f -size +2c -exec sh -c '
  for f in "$@"; do
    LC_ALL=C head -c 2 -- "$f" 2>/dev/null | LC_ALL=C grep -aq "^MZ" && printf "%s\n" "${f#'"$SCAN"'/}"
  done
  exit 0' _ {} + || true)"
# $SCAN is deliberately NOT deleted here any more. The content-identity block near
# the end of this file hashes the same extract, and extracting a 40 MB archive a
# second time to ask another question about the same bytes is waste. The EXIT trap
# still removes it, whichever check exits first.
if [ -n "$PE_BY_MAGIC" ]; then
  echo "ERROR: the archive contains Windows executable code. These files BEGIN WITH \"MZ\","
  echo "       which is a Windows executable or DLL whatever they are named:"
  printf '         %s\n' "$PE_BY_MAGIC"
  echo "       If a new dependency brought this in, remove the dependency. Do not"
  echo "       add an exception here — the exception is what the heuristic sees."
  exit 1
fi
echo "No Windows executables in the archive by CONTENT either (nothing begins with MZ) — checked, not assumed."

# -----------------------------------------------------------------------------
# The .ps1 and .bat files must be pure ASCII, or carry a byte-order mark.
#
# Windows PowerShell 5.1 is what every .bat launcher starts, and with no BOM it
# decodes a file as the machine's ANSI code page, not as UTF-8. A file saved as
# UTF-8 then prints an em dash to the council as "â€”" in the middle of a
# sentence about their backup, and a smart quote inside a string can change what
# the string IS. cmd.exe has the same problem with .bat files, on a different
# code page again.
#
# ASCII is the fix that needs no BOM and cannot be lost by an editor, so ASCII
# is the rule and this is what keeps it. If a file ever genuinely needs a
# non-ASCII character, save it as UTF-8 WITH a BOM and this check passes.
# -----------------------------------------------------------------------------
NON_ASCII=""
for f in "$REPO_DIR"/*.ps1 "$REPO_DIR"/*.bat "$REPO_DIR"/deploy/*.ps1 "$REPO_DIR"/deploy/*.bat; do
  [ -f "$f" ] || continue
  # A UTF-8 BOM (EF BB BF) tells PowerShell 5.1 how to decode the file, so a
  # file that has one is allowed anything.
  if [ "$(LC_ALL=C head -c 3 -- "$f" | LC_ALL=C od -An -tx1 | tr -d ' \n')" = "efbbbf" ]; then continue; fi
  # Delete every ASCII byte; anything left is >= 0x80. No regex, no locale
  # surprises, and it works with any tr and any grep.
  if LC_ALL=C tr -d '\000-\177' < "$f" | LC_ALL=C grep -q .; then
    NON_ASCII="$NON_ASCII $(basename "$f")"
  fi
done
if [ -n "$NON_ASCII" ]; then
  echo "ERROR: these shipped scripts contain non-ASCII bytes and have no byte-order mark:"
  printf '        %s\n' $NON_ASCII
  echo "       Windows PowerShell 5.1 and cmd.exe will decode them as the PC's ANSI code"
  echo "       page, so an em dash reaches the council as \"â€”\" inside a sentence about"
  echo "       their backup. Replace the character with ASCII, or save the file as UTF-8"
  echo "       with a BOM."
  exit 1
fi
echo "Every shipped .ps1 and .bat is pure ASCII — PowerShell 5.1 cannot mis-decode them."

# The dependency that caused it must be gone from the delivery, not merely
# unused: a folder for it sitting unreferenced in the package is still a folder
# full of binaries as far as a scanner is concerned.
[ "$(printf '%s\n' "$LISTING" | grep -c 'node_modules/node-windows/')" -eq 0 ] \
  || { echo "ERROR: node-windows is back in the archive — that package vendors winsw.exe and sudo.exe, which is what got a customer's download deleted by antivirus."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -c "$FOLDER/service/package.json")" -eq 0 ] \
  || { echo "ERROR: service/package.json is back. service/ has no dependencies on purpose — a package.json there is how node-windows (and its .exe files) got in last time. Keep it standard-library only."; exit 1; }
#
# …and no shipped script may still try to LOAD it, which would fail on the
# council's PC with no way to fix it offline. Only a real load or install counts:
# the comments in these files talk about node-windows at length, on purpose,
# because a future reader needs to know why the boot-time install looks the way
# it does. Banning the word would delete the explanation.
NW_REFS="$(grep -rlE "require\(['\"]node-windows['\"]\)|npm +(ci|install).*node-windows" \
  "$REPO_DIR/service" "$REPO_DIR"/*.bat "$REPO_DIR"/*.ps1 2>/dev/null || true)"
[ -z "$NW_REFS" ] \
  || { echo "ERROR: these shipped scripts still load or install node-windows:"; printf '         %s\n' $NW_REFS; echo "       The package no longer contains it, so they would fail on the council's PC."; exit 1; }

# No development dependencies. These three are the loudest members of the dev
# tree; if --omit=dev ever stops being honoured, one of them shows up first.
for dev in "node_modules/typescript/" "node_modules/@nestjs/cli/" "node_modules/ts-node/"; do
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$dev")" -eq 0 ] || { echo "ERROR: development dependency $dev shipped in the archive."; exit 1; }
done

[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/SBOM.json")" -ge 1 ] || { echo "ERROR: SBOM.json missing — a council cannot answer 'what third-party code is in this?'"; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/vendor-manifest.json")" -ge 1 ] || { echo "ERROR: vendor-manifest.json missing — Setup could not verify the vendored trees."; exit 1; }

# -----------------------------------------------------------------------------
# Path length, because this is a Windows product and node_modules nests.
#
# Windows' classic limit is 260 characters for a FULL path, and long-path support
# is off by default on plenty of council SOEs. The archive's paths are relative,
# so the budget is: longest path in here + wherever the operator extracts to.
# Capping at 180 leaves 80 characters for the extraction root — comfortably more
# than "C:\Users\<name>\Downloads\" — while still failing loudly if some future
# dependency brings a deeply nested tree with it. A council whose extract silently
# dropped the last few files would otherwise find out from MODULE_NOT_FOUND.
# -----------------------------------------------------------------------------
# One awk pass, no `| head`: head closes the pipe on the first line and SIGPIPEs
# everything upstream, which under `set -o pipefail` reads as a build failure —
# the same trap the note above the archive checks warns about.
LONGEST="$(zip_names | awk 'length($0) > m { m = length($0); p = $0 } END { print m, p }')"
LONGEST_LEN="${LONGEST%% *}"
[ "$LONGEST_LEN" -le 180 ] || { echo "ERROR: longest path in the archive is $LONGEST_LEN characters, over the 180 budget for Windows' 260-char limit:"; echo "       ${LONGEST#* }"; exit 1; }
echo "Longest path in the archive: $LONGEST_LEN characters (budget 180, leaving 80 for the extraction folder)."

# local-config.ps1 holds the council's DATABASE_URL, password included. A council
# that zips its own folder to send to support must not ship its database password
# with it, and neither must we.
[ "$(printf '%s\n' "$LISTING" | grep -c 'local-config.ps1')" -eq 0 ] || { echo "ERROR: local-config.ps1 (contains the database password) leaked into archive."; exit 1; }
# And the TEST environment's configuration file, which holds the password of a
# database containing a COPY of everything production holds. It needs its own
# check because the pattern above does not match it — and a copy of the council's
# register is exactly as sensitive as the original.
[ "$(printf '%s\n' "$LISTING" | grep -c 'local-config-test.ps1')" -eq 0 ] || { echo "ERROR: local-config-test.ps1 (contains the test database password) leaked into archive."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -c 'local-config-training.ps1')" -eq 0 ] || { echo "ERROR: local-config-training.ps1 (contains the training database password) leaked into archive."; exit 1; }
# The backup and restore launchers are the only protection a council has against
# losing everything, so treat them as required contents, not optional extras.
# local-network.ps1 holds the certificate password and two signing secrets;
# certs/ holds a private key. Neither may ever travel in a package.
[ "$(printf '%s\n' "$LISTING" | grep -c 'local-network.ps1')" -eq 0 ] || { echo "ERROR: local-network.ps1 (certificate password + signing secrets) leaked into archive."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -c "$FOLDER/certs/")" -eq 0 ] || { echo "ERROR: certs/ (private key) leaked into archive."; exit 1; }
# The secure front door, the backup scripts and the upgrade pair are all
# protection a council cannot add for themselves, so treat them as required
# contents rather than optional extras — a package missing any of them is not
# shippable.
#
# Upgrade/Rollback earn their place for the same reason Backup/Restore do, and
# for one of their own: migrations in this product are FORWARD-ONLY — no down
# files, nothing that removes a schema_migrations row. So a rollback is
# "restore the database AND put the old folder back, together", and the only
# thing that makes that possible is the state file Upgrade.bat writes before it
# migrates. Ship the upgrade script without the rollback one and a council can
# move forward with no way back.
#
# The SIX test-environment files are required contents for a reason all of their
# own, and it is the sharpest one on this list. Ship Start-Test.bat without
# start-test-windows.ps1 and a council gets a launcher that does nothing. Ship
# Refresh-Test.bat without db/environment-stamp.js and the refresh cannot check
# which database is which — which is the only thing standing between "refill the
# test environment" and "replace the council's live register with a copy of it".
# A half-shipped test environment is worse than none, because the half that is
# missing is always the half that says no.
#
# The three service\ scripts are required contents for a reason of their own.
# Install-Service.bat registers a scheduled task whose action is
# `node service\run-service.js api`; ship the .bat without the runner and the
# task registers cleanly, reports success, and then does nothing at every boot
# forever — a failure with no error message anywhere. Uninstall-Service.bat is
# required for the matching reason: a boot task pointing at a folder the council
# has replaced must always be removable.
for f in Backup.bat Restore.bat backup-windows.ps1 restore-windows.ps1 \
         Upgrade.bat upgrade-windows.ps1 Rollback.bat rollback-windows.ps1 \
         Start-Secure.bat start-secure-windows.ps1 Configure-Network.bat \
         configure-network.ps1 certificate-helper.ps1 proxy/proxy.cjs \
         Install-Service.bat Uninstall-Service.bat service/run-service.js \
         service/install-service.js service/uninstall-service.js \
         Setup-Test.bat Start-Test.bat start-test-windows.ps1 \
         Start-Resident-App-Test.bat start-resident-app-test-windows.ps1 \
         Refresh-Test.bat refresh-test-windows.ps1 db/environment-stamp.js \
         Setup-Training.bat Start-Training.bat start-training-windows.ps1 \
         Start-Resident-App-Training.bat start-resident-app-training-windows.ps1 \
         Refresh-Training.bat; do
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/$f")" -ge 1 ] || { echo "ERROR: $f missing from archive."; exit 1; }
done

# The deploy\ folder is how a build reaches the live server: deploy-live.bat and
# Deploy-LGERP.ps1 on the PC, release.sh on the server. Every build ships all of
# it. release.sh runs under bash on Linux, so a CRLF line ending would stop it at
# its first line; it must stay LF.
# deploy-nirc-live.bat and deploy-nirc-test.bat (21 November 2026): the NIRC
# server's own deploy commands, kept in every build at Gloria's request.
for f in deploy/deploy-live.bat deploy/deploy-test.bat deploy/deploy-nirc-live.bat deploy/deploy-nirc-test.bat deploy/Deploy-LGERP.ps1 deploy/release.sh deploy/README.txt; do
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/$f")" -ge 1 ] || { echo "ERROR: $f missing from archive. Production deployment needs the whole deploy folder."; exit 1; }
done
if LC_ALL=C grep -q $'\r' "$REPO_DIR/deploy/release.sh"; then
  echo "ERROR: deploy/release.sh has Windows (CRLF) line endings. It runs under bash on the server and must be LF."; exit 1
fi
echo "deploy folder present: deploy-live.bat, deploy-test.bat, deploy-nirc-live.bat, deploy-nirc-test.bat, Deploy-LGERP.ps1, release.sh (LF), README.txt."

# The three documents that answer "how does our data get IN, how does it get OUT
# again, and how does it lawfully STOP EXISTING" — the questions a council's
# records manager and their procurement people ask before they ask anything else.
#
# EDRMS.md earns a required-contents check for a reason the others do not have:
# it is the page that stops LGERP's built-in document repository being a trap.
# Most NSW councils already run an EDRMS; the ones that do not need to know, in
# writing and in the package, that twenty years of files can leave — that the
# export is a folder plus an index every EDRMS bulk loader already eats, that it
# is written DECRYPTED and the folder is therefore a staging area to be purged,
# that 'derived' metadata is a guess, and exactly what is not built. A package
# that shipped the feature without that page would ship the capability and not
# the honesty.
#
# It now carries the DROP FOLDER as well, and that half needs the page more than
# the export half does, because it is operational rather than occasional: which
# subfolder the council's ingestion must be pointed at and which one it must be
# told to EXCLUDE (a watcher on the root ingests half-written files), that
# `written` is not custody, and that a drop folder is claimed by one environment
# so a refreshed test system refuses to push the corpus through the live EDRMS a
# second time. None of that is discoverable from the screen alone, and a council
# that reads it a fortnight after go-live reads it out of this archive.
#
# No new file: the adapter's documentation is a section of EDRMS.md and a section
# of INSTALL-TEST-PLAN.md, both of which are already required below. Nothing else
# the adapter needs is a shipped artefact — migration 0238 travels with db/, and
# the module is compiled into apps/api/dist like everything else.
#
# DISPOSAL.md earns it for a harder reason than either of them. Sentencing and
# disposal is the only part of this product that DESTROYS a council's records,
# and destroyed is destroyed — there is no recovery path from a wrong answer. The
# page is where the council is told, in writing and in the package rather than in
# a conversation nobody wrote down: that NO disposal classes ship and why, that a
# hold beats a due date always, that a destruction needs two people, that the
# disposal register keeps document titles on purpose and must be kept
# permanently, and exactly what is not built. Shipping the ability to destroy
# records without that page would be shipping the capability and not the honesty
# — and here the honesty is the part that keeps the destruction lawful.
# INSTALL-TEST-PLAN.md earns it because the thing it tests has never been run.
# Thirteen PowerShell scripts and fourteen .bat launchers are how every council
# installs, and not one of them has ever been executed — there is no PowerShell in
# the environment they were written in. The plan is the only way that gap gets
# closed, and a plan that is not in the archive is a plan nobody follows.
#
# SETTINGS-REFERENCE.txt is the list of every setting the product reads, and it
# is a required content because of what it REPLACED. It used to ship as
# `.env.example`, and that name told a council something untrue: there is no
# dotenv and no @nestjs/config anywhere in the server, main.ts reads process.env
# directly, and on Windows the environment is whatever local-config.ps1 put
# there. A council that followed the old file and wrote a .env got no effect and
# no error - so they would believe their attachments had been moved out of the
# database while every byte was still in it, and find out at a restore. The file
# now says how a setting is really set, and warns that re-running Setup rewrites
# local-config.ps1 and takes any line they added with it.
for f in MIGRATION.md EDRMS.md CONTENT-MANAGER.md DISPOSAL.md INSTALL-TEST-PLAN.md SETTINGS-REFERENCE.txt; do
  [ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/$f")" -ge 1 ] || { echo "ERROR: $f missing from archive."; exit 1; }
done
# And the name that was wrong must not come back. A .env.example beside
# SETTINGS-REFERENCE.txt would send a council straight back to writing a .env
# that nothing reads.
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/.env.example")" -eq 0 ] \
  || { echo "ERROR: .env.example is back in the archive. LGERP has no .env loader, so that file tells a council to configure the product in a way that silently does nothing. It is SETTINGS-REFERENCE.txt now."; exit 1; }

# -----------------------------------------------------------------------------
# THE PUBLISHED RETENTION AND DISPOSAL AUTHORITIES.
#
# LGERP ships ten NSW State Archives authorities with all 1,491 of their classes,
# and what makes that safe is that nobody typed them: db/seed/0098 is GENERATED
# from the exports State Archives issue, staged verbatim in db/authorities/, by
# db/gen-authority-seed.js.
#
# BOTH HALVES ARE REQUIRED CONTENTS, for different reasons.
#
#   THE SEED, because without it a clean extract installs a disposal module with
#   no authorities in it — every record unsentenceable, every screen saying the
#   class list has never been loaded, and no way for a council to tell whether
#   that is a fault or the design.
#
#   THE SOURCE FILES, because an authority is a legal instrument and "where did
#   this retention period come from" must have an answer that is not "it was in
#   the database when we got it". They are also what a records specialist reads
#   when State Archives revise an authority and they need to see what they are
#   replacing — and they are the generator's input, so a package without them
#   cannot reproduce its own seed.
#
# The COUNT is checked, not just the folder: eighteen files, ten schedules and
# eight classification schemes. A partial set produces a partial instrument.
# -----------------------------------------------------------------------------
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/db/seed/0098_disposal_authority_classes.sql")" -ge 1 ] \
  || { echo "ERROR: db/seed/0098_disposal_authority_classes.sql missing — a clean install would have no disposal authorities and could sentence nothing."; exit 1; }
AUTH_FILES="$(printf '%s\n' "$LISTING" | grep -c "$FOLDER/db/authorities/.*\.txt")"
[ "$AUTH_FILES" -eq 18 ] \
  || { echo "ERROR: db/authorities/ has $AUTH_FILES published authority file(s) in the archive, expected 18. The shipped seed is generated from these, and a council cannot check a retention period against a file that is not there."; exit 1; }
echo "Disposal authorities: $AUTH_FILES published State Archives exports plus the generated seed are in the archive."

# -----------------------------------------------------------------------------
# THE CONTAINMENT REGISTRY.
#
# db/seed/0105 is what puts `records.file_parent` into a database, and it is
# GENERATED from apps/api/src/records/file-parts.ts by db/gen-file-parent-seed.js
# for the same reason 0098 is generated: one list, two readers, and no hand copy
# that can drift.
#
# It is a REQUIRED CONTENT because without it a fresh install has an EMPTY
# registry until the API has booted at least once — and an empty registry is not
# an error anybody sees. It is a development application that is a file with no
# parts: its referral responses, submissions and inspection reports on no file at
# all, and a short, confident answer to "what is on this file". A psql session, an
# offline script, a cutover run from the command line and a support engineer all
# get that answer, and nothing about it looks wrong.
#
# The generator ships beside it, because a package that cannot reproduce its own
# seed cannot be checked against the code it came from.
# -----------------------------------------------------------------------------
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/db/seed/0105_record_file_parts.sql")" -ge 1 ] \
  || { echo "ERROR: db/seed/0105_record_file_parts.sql missing — a fresh install would have an empty containment registry, so every file would be missing everything raised on it until the API had run."; exit 1; }
[ "$(printf '%s\n' "$LISTING" | grep -F -c "$FOLDER/db/gen-file-parent-seed.js")" -ge 1 ] \
  || { echo "ERROR: db/gen-file-parent-seed.js missing — the shipped containment registry could not be regenerated or checked against file-parts.ts."; exit 1; }
echo "Containment registry: the generated file-parent seed and its generator are in the archive."

# =============================================================================
# THE CONTENT IDENTITY. An identifier for the delivery that nobody types.
#
# APP_BUILD is a person's statement of intent, so two different trees can wear
# the same one, and one already did: a delivered LGERP.zip carried
# setup-windows.ps1 at 543 lines while the tree had 733, both stamped
# `powershell-parsed-2026-09-12b`. The square-bracket install dead end and the
# missing version floors were therefore still in the deliverable, and
# /api/health said everything was fine. This is the same failure as "most 'it is
# not working' reports have been a stale server", one level up: a stale PACKAGE.
#
# So the archive now carries build-manifest.txt (one `<sha256>  <path>` line per
# shipped file) and build-id.json (the twelve-character identity, which is just
# the SHA-256 of that manifest, plus the APP_BUILD it was stamped with). Both go
# into the repo as well, for the same reason vendor-manifest.json keeps a copy
# there: the release check can then read what the last package contained without
# unzipping it.
#
# WHY IT IS TAKEN FROM THE ARCHIVE AND NOT FROM THE REPO. The list of files that
# count is the list of files that shipped, enumerated from the finished archive.
# That means there is no second copy of this script's exclusion rules living in
# db/buildid.js and drifting out of step with the ones above.
#
# WHY IT IS TAKEN AFTER SIGNING. A signed .ps1 has a signature block appended, so
# it is not the same bytes as the repo's copy. The identity describes what a
# council actually receives, so it must be computed on the far side of that.
#
# WHAT IS HELD OUT, AND WHY. Determinism is the whole point: two runs over an
# unchanged tree must produce the same twelve characters, or nobody can use them
# to tell two deliveries apart. So this hashes only files it does not itself
# write. That rules out SBOM.json and vendor-manifest.json (both carry a
# generatedAt timestamp), build-id.json and build-manifest.txt (a manifest cannot
# contain its own hash), and node_modules (nine thousand files whose author is
# `npm ci`, whose real identity is the LOCK FILES, which ARE hashed, and which
# vendor-manifest.json already proves by count, bytes and a require() probe).
# =============================================================================
APP_BUILD="$(sed -n "s/^export const APP_BUILD = '\([^']*\)'.*/\1/p" "$REPO_DIR/apps/api/src/version.ts")"
[ -n "$APP_BUILD" ] \
  || { echo "ERROR: could not read APP_BUILD out of apps/api/src/version.ts. The identity card records which stamp a package was built under, and a package with no stamp is the problem this block exists to end."; exit 1; }

ID_LIST="$STAGE/identity-files.txt"
# Directories (trailing /) are not content. node_modules and the four generated
# files are held out for the reasons in the note above. LC_ALL=C sort so the order
# is byte order, which is what db/buildid.js hashes in and what `sha256sum -c`
# and a plain `sort` on any machine will agree with.
zip_names \
  | grep -v '/$' \
  | grep -v "^$FOLDER/.*node_modules/" \
  | sed "s#^$FOLDER/##" \
  | grep -vxF 'SBOM.json' \
  | grep -vxF 'vendor-manifest.json' \
  | grep -vxF 'build-id.json' \
  | grep -vxF 'build-manifest.txt' \
  | LC_ALL=C sort > "$ID_LIST"
[ -s "$ID_LIST" ] || { echo "ERROR: no shipped files to identify. The archive listing was read as empty, which means the identity would be a hash of nothing."; exit 1; }

# db/buildid.js writes both files into the extract AND into the repo, and refuses
# outright if the content has changed since the last package while APP_BUILD has
# not. Read its error text before deciding it is in the way: a package that
# cannot be told apart from the previous one is the failure, not the check.
IDENTITY_OUT="$(node "$REPO_DIR/db/buildid.js" --write "$SCAN/$FOLDER" "$ID_LIST" "$APP_BUILD" "$SIGN_STATE" "$REPO_DIR")" || {
  # Delete the archive on this one failure, alone among the checks in this file.
  # Everything else here describes a package that is wrong; this describes a
  # package that is INDISTINGUISHABLE from a different one, and an artefact like
  # that must not be sitting on disk waiting for somebody to send it.
  rm -f "$OUT"
  echo "       LGERP.zip has been deleted so it cannot be delivered by mistake."
  exit 1
}
CONTENT_ID="${IDENTITY_OUT%% *}"
ID_FILES="$(printf '%s' "$IDENTITY_OUT" | cut -d' ' -f2)"
ID_BYTES="$(printf '%s' "$IDENTITY_OUT" | cut -d' ' -f3)"

( cd "$SCAN" && zip -q "$OUT" "$FOLDER/build-id.json" "$FOLDER/build-manifest.txt" )
# Re-read the listing rather than trusting the append: these two files are what a
# support call reads to answer "which build is this", and a delivery without them
# is back to having only a stamp somebody typed.
for f in build-id.json build-manifest.txt; do
  [ "$(unzip -Z1 "$OUT" "$FOLDER/$f" 2>/dev/null | grep -c "$f")" -ge 1 ] \
    || { echo "ERROR: $f did not make it into the archive, so the package would have no identity but the typed one."; exit 1; }
done

# -----------------------------------------------------------------------------
# AND NOW THE HARD PART: the archive must BE the tree.
#
# Everything above proves things about the archive on its own terms. This proves
# the archive against the working tree it claims to have come from, file by file,
# by re-hashing every path the manifest names against $REPO_DIR. It is the
# assertion the delivery did not have: nothing in this script or in
# db/releasecheck.js used to hash or compare the package to the tree at all.
#
# When a code-signing certificate is configured the shipped .ps1 files have had a
# signature block appended after they were copied out of the repo, so those two
# are legitimately different bytes and only those are skipped. Every other file
# is compared, signing on or off.
# -----------------------------------------------------------------------------
if [ "$SIGNED_COUNT" -gt 0 ]; then
  IDENTITY_SKIP=(--skip-suffix .ps1)
  echo "Comparing the archive against the tree (the $SIGNED_COUNT signed .ps1 files are skipped: a signature block is appended after the repo copy is read)."
else
  IDENTITY_SKIP=()
fi
node "$REPO_DIR/db/buildid.js" --verify "$REPO_DIR" "${IDENTITY_SKIP[@]+"${IDENTITY_SKIP[@]}"}" >/dev/null || {
  echo "ERROR: the archive is not the tree. The files listed above are in LGERP.zip with different"
  echo "       bytes from the ones in $REPO_DIR, or are missing from the tree entirely."
  echo "       Re-run the listing with: node db/buildid.js --verify \"$REPO_DIR\""
  node "$REPO_DIR/db/buildid.js" --verify "$REPO_DIR" "${IDENTITY_SKIP[@]+"${IDENTITY_SKIP[@]}"}" || true
  rm -f "$OUT"
  echo "       LGERP.zip has been deleted so it cannot be delivered by mistake."
  exit 1
}
echo "Content identity: $CONTENT_ID  ($ID_FILES shipped files, $(awk -v b="$ID_BYTES" 'BEGIN { printf "%.1f", b / 1048576 }') MB, stamped $APP_BUILD)."
echo "                  Proven against the tree: every one of those files in the archive is the file in $REPO_DIR."

# =============================================================================
# THE DETACHED CHECKSUM. Written LAST, on purpose: it is a fingerprint of the
# finished, fully-checked archive, so nothing above can change the bytes after
# the number is taken.
#
# WHAT IT PROVES. That the LGERP.zip a council is holding is byte-for-byte the
# one this build produced. It catches the two things that actually go wrong in
# this delivery: a download that stopped early, and a mail gateway or file share
# that rewrote the archive on the way through. Both of those otherwise surface
# hours later as a half-installed system.
#
# WHAT IT DOES NOT PROVE. Anything about WHO built it. It is a hash, not a
# signature: whoever can replace the zip can replace the .sha256 file sitting
# next to it just as easily. The number is only worth having if it reaches the
# council by a DIFFERENT ROUTE from the zip, which in practice means typed into
# an email. That is why the ready-to-send wording is printed below rather than
# left for somebody to invent on the day.
#
# It is deliberately ONE hash of the whole archive rather than a hash of every
# file inside it. Per-file hashes are what vendor-manifest.json already covers,
# by count and by size, and for the reason given at that manifest: hashing 9,000
# files on a council PC costs real time at Setup and defends against nothing
# that a hash shipped alongside the files can defend against.
# =============================================================================
ZIP_SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
# One line, standard format, so `sha256sum -c LGERP.zip.sha256` works unmodified.
# Everything a human needs to read is printed to the console instead, because the
# person who has to act on it reads an email, not a checksum file.
printf '%s  %s\n' "$ZIP_SHA" "$(basename "$OUT")" > "$OUT.sha256"

echo "OK: $OUT ($(du -h "$OUT" | cut -f1)) — single top-level folder '$FOLDER/', dist + vendored production node_modules included, no dev dependencies, no symlinks."
echo "Scripts: $SIGN_STATE."
# Two different identifiers, printed together on purpose, because they answer two
# different questions. The SHA-256 answers "did this file arrive intact"; it
# changes if a single byte of the zip changes, including the timestamps zip
# stores, so it can never tell you whether two packages hold the same SOFTWARE.
# The content identity answers "which build is this", and two runs over an
# unchanged tree produce the same one.
echo "Content: $CONTENT_ID  (build-id.json inside the zip, and a copy in the repo)"
echo "SHA-256: $ZIP_SHA  (also written to $OUT.sha256)"
echo ""
echo "  ---- send this to the council SEPARATELY from the zip, e.g. paste into the email ----"
echo "  Before you open LGERP.zip, please check it arrived intact."
echo "  Open PowerShell, change to the folder holding the file, and run:"
echo ""
echo "      Get-FileHash LGERP.zip -Algorithm SHA256"
echo ""
echo "  The Hash it prints should match this exactly (case does not matter):"
echo ""
echo "      $ZIP_SHA"
echo ""
echo "  If it does not match, the download is damaged or incomplete. Delete it and"
echo "  ask us for another copy. Do not install it."
echo ""
echo "  For your records, the build inside this package is:"
echo ""
echo "      $CONTENT_ID   ($APP_BUILD)"
echo ""
echo "  The same two lines are in build-id.json inside the zip, and the running system"
echo "  shows them at http://localhost:3000/health. Quote them when you contact support."
echo "  ------------------------------------------------------------------------------------"
