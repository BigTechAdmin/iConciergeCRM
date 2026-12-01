#!/usr/bin/env bash
# =============================================================================
# LGERP Resident app — open it on THIS computer (no Expo, no install).
#
#   ./start-resident-app.sh
#
# Serves the pre-built resident app with a tiny built-in Node server (nothing to
# install). It is the same app as the Expo route, just served as a ready-made
# web build — the reliable way to open it on this computer.
#
# Start the main system first (the API on port 3000) so the app has data.
# =============================================================================
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ ! -f "$ROOT/apps/mobile/dist/index.html" ]; then
  echo "The pre-built resident app is missing at apps/mobile/dist."
  echo "Please use the latest build zip (extract it fresh) and try again."
  exit 1
fi
PORT="${PORT:-8081}"
echo "Opening the LGERP Resident app at http://localhost:$PORT"
echo "(Make sure the API is running on port 3000 too.)"
cd "$ROOT/apps/mobile"
PORT="$PORT" exec node serve.cjs
