#!/usr/bin/env node
/* =============================================================================
 * LGERP Resident — one-command launcher.
 *
 * You should NOT have to look up your computer's IP address. This script:
 *   1. auto-detects your machine's LAN IP (so a phone on the same Wi-Fi can
 *      reach the API running on your computer),
 *   2. installs the app's dependencies the first time (if needed),
 *   3. starts Expo pointed at your LGERP API.
 *
 * Just run:   npm run dev        (from apps/mobile)
 *        or:  node scripts/start.js
 *
 * Everything is overridable — nothing is hard-coded:
 *   LGERP_API_URL   full API URL (skips auto-detect)  e.g. http://10.0.0.5:3000
 *   LGERP_API_PORT  API port for auto-detect (default 3000)
 *   LGERP_COUNCIL   council code (default DEMO)
 *   LGERP_APP_PORT  port for Expo/Metro (default 8081)
 * or pass flags:    node scripts/start.js --api http://10.0.0.5:3000 --council DEMO
 * Extra flags (e.g. --tunnel, --clear, --ios, --android) are passed to Expo.
 * ===========================================================================*/
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

const APP_DIR = path.resolve(__dirname, '..');
const { claimPort } = require(path.join(APP_DIR, 'port-guard.cjs'));

/** Expo/Metro's port. Overridable, and reclaimed before Expo ever sees it. */
const EXPO_PORT = Number(process.env.RCT_METRO_PORT || process.env.LGERP_APP_PORT || 8081);

// ---- parse our own flags, pass the rest through to Expo ---------------------
const argv = process.argv.slice(2);
const passthrough = [];
let apiFlag = null;
let councilFlag = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--api' || a === '--api-url') { apiFlag = argv[++i]; }
  else if (a === '--council') { councilFlag = argv[++i]; }
  else passthrough.push(a);
}

// ---- work out the LAN IP ----------------------------------------------------
function lanIPv4() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const net of ifaces[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      candidates.push({ name, address: net.address });
    }
  }
  // Prefer typical home/office private ranges; then anything non-internal.
  const score = (ip) =>
    ip.startsWith('192.168.') ? 3 : /^10\./.test(ip) ? 2 : /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ? 2 : 1;
  candidates.sort((a, b) => score(b.address) - score(a.address));
  return candidates[0]?.address || null;
}

// Two different ports live in this file and they must not share a name: the API
// the app talks to, and the Metro port Expo serves on.
const apiPort = process.env.LGERP_API_PORT || '3000';
const council = councilFlag || process.env.LGERP_COUNCIL || 'DEMO';
let apiUrl = apiFlag || process.env.LGERP_API_URL || null;
let detectedIp = null;
if (!apiUrl) {
  detectedIp = lanIPv4();
  if (detectedIp) {
    apiUrl = `http://${detectedIp}:${apiPort}`;
  } else {
    apiUrl = `http://localhost:${apiPort}`;
  }
}

// ---- first-run / self-heal: install dependencies if any are missing ---------
// We check a handful of REQUIRED packages (not just node_modules existing), so an
// install left incomplete — or done from an older package.json — is repaired
// automatically instead of failing later inside Expo's bundler.
const REQUIRED = ['expo', 'expo-asset', 'expo-status-bar', 'expo-secure-store', 'expo-constants', 'expo-image-picker', 'react-native', '@react-navigation/native', 'react-dom', 'react-native-web', '@expo/metro-runtime'];
const missing = REQUIRED.filter((p) => !fs.existsSync(path.join(APP_DIR, 'node_modules', ...p.split('/'))));
if (missing.length) {
  console.log(`\n📦  Installing the app’s dependencies (${missing.join(', ')})… this can take a few minutes the first time.\n`);
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: APP_DIR, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('\n❌  npm install failed. Please run it manually: cd apps/mobile && npm install\n'); process.exit(r.status || 1); }
}

// ---- banner -----------------------------------------------------------------
const line = '─'.repeat(58);
console.log(`\n┌${line}┐`);
console.log('│  LGERP Resident — starting Expo');
console.log(`│  API:      ${apiUrl}`);
console.log(`│  Council:  ${council}`);
if (detectedIp) console.log(`│  (auto-detected your computer's IP: ${detectedIp})`);
console.log('│');
console.log('│  Make sure the LGERP API is running on this computer, e.g.');
console.log('│  double-click Start.bat (Windows) or run the API from apps/api.');
console.log('│');
console.log('│  Then press  i  (iOS sim) /  a  (Android) — or scan the QR');
console.log('│  code with the Expo Go app on your phone (same Wi-Fi).');
console.log(`└${line}┘\n`);

// ---- make sure the port is actually ours before Expo asks about it ---------
//
// Expo's behaviour when 8081 is taken is to STOP and ask "Use port 8082
// instead? (Y/n)". In a window the user double-clicked and walked away from,
// that is indistinguishable from a hang — and the usual reason the port is taken
// is a previous run of this very app that did not exit when its window closed.
//
// So we settle it first: reclaim the port if it is ours, step aside if it is
// somebody else's, and pass the answer to Expo with --port so it never asks.
const metroPort = claimPort(EXPO_PORT, APP_DIR, 'resident app');
const portArgs = passthrough.some((a) => a === '--port' || a === '-p') ? [] : ['--port', String(metroPort)];

// ---- launch Expo ------------------------------------------------------------
const env = { ...process.env, LGERP_API_URL: apiUrl, LGERP_COUNCIL: council, RCT_METRO_PORT: String(metroPort) };
const child = spawn('npx', ['expo', 'start', ...portArgs, ...passthrough], {
  cwd: APP_DIR,
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});

// Closing this window, or Ctrl-C, must take Expo and its children with it —
// leaving Metro behind is what created the stale-port problem in the first place.
let stopping = false;
const stopChild = () => {
  if (stopping) return;
  stopping = true;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch { /* it may already have gone */ }
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => { stopChild(); process.exit(0); }); } catch { /* not all signals exist everywhere */ }
}
process.on('exit', stopChild);

child.on('exit', (code) => process.exit(code ?? 0));
