#!/usr/bin/env bash
# =============================================================================
# LGERP Resident app — start it (macOS / Linux).
#
#   ./start-mobile.sh
#
# Auto-detects your computer's IP, installs the app's dependencies the first
# time, and starts Expo. Then press  i  (iOS simulator) or  a  (Android), or
# scan the QR code with the Expo Go app on your phone (same Wi-Fi).
#
# The LGERP API must be running on this computer first (see Start.bat / apps/api).
# Override anything:  LGERP_API_URL=http://10.0.0.5:3000 LGERP_COUNCIL=DEMO ./start-mobile.sh
# =============================================================================
set -e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT/apps/mobile"
exec node scripts/start.js "$@"
