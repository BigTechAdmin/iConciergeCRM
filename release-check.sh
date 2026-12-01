#!/usr/bin/env bash
# =============================================================================
# LGERP release gate — the single command that ships a package WITHOUT regression.
#
# It refuses to produce LGERP.zip unless, in order:
#   1. the API and website both compile and build cleanly (fresh dist);
#   2. the FULL automated suite passes — every module test PLUS the release check
#      (fresh Setup.bat-style install, migrate/seed idempotency, and the pre-built
#      server booting and serving the key endpoints);
#   3. the package builds and its structure verifies (single lgerp/ folder, dist
#      included, the PRODUCTION node_modules for db/apps/api/service vendored in
#      so Setup needs no internet, and no dev dependencies and no symlinks).
#
# Any failure stops the gate and NO zip is produced, so a broken build can never
# be delivered. Run this instead of package.sh whenever cutting a release.
#
# Usage:  bash release-check.sh
# Needs:  DATABASE_URL (same as the test suites).
# =============================================================================
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
say() { printf '\n\033[35m== %s ==\033[0m\n' "$1"; }

if [ -z "${DATABASE_URL:-}" ]; then echo "ERROR: DATABASE_URL is not set (needed for the test suite)."; exit 1; fi

say "0/3  Styling guard (no hard-coded colour, no new inline styles, both apps)"
( cd "$ROOT" && node db/style-guard.js )
( cd "$ROOT" && node db/gen-theme-tokens.js --check )
( cd "$ROOT" && node db/gen-reflow.js --check )

say "1/3  Building the server and website (fresh dist)"
( cd "$ROOT/apps/api" && npm run build )
( cd "$ROOT/apps/web" && npm run build )
[ -f "$ROOT/apps/api/dist/main.js" ]     || { echo "ERROR: API build produced no dist/main.js"; exit 1; }
[ -f "$ROOT/apps/web/dist/index.html" ]  || { echo "ERROR: web build produced no dist/index.html"; exit 1; }

say "2/3  Running the full automated suite (modules + fresh-install release check)"
( cd "$ROOT/db" && node testall.js )

say "3/3  Building and verifying the package"
bash "$ROOT/package.sh"

say "RELEASE GATE PASSED"
echo "LGERP.zip is safe to deliver — fresh install proven, all suites green, package structure verified."
