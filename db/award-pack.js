#!/usr/bin/env node
/* =============================================================================
 * AWARD PACKS: sign and check (WF-B1)
 *
 * An award pack is the JSON file that tells LGERP about an award: when it was
 * made, when it starts, when it is due to be replaced, the increases it sets
 * and its Table 1 minimum rates. BTC writes and signs a new pack whenever the
 * NSW IRC makes or varies the award, and ships it in every release (and on its
 * own when it cannot wait for a release).
 *
 * The signature is Ed25519 over the pack with its keys in sorted order and the
 * "signature" member left out. LGERP holds BTC's PUBLIC key in
 * apps/api/src/payroll/award-pack.keys.ts and refuses to load a pack that
 * does not check against it, so a pack cannot be altered on the way to a
 * council (a rate typed wrongly, an increase removed) without that showing.
 *
 * The PRIVATE key is never in the package. It lives with BTC.
 *
 *   node db/award-pack.js sign   <pack.json> <private-key.pem>   (writes the signature into the file)
 *   node db/award-pack.js verify <pack.json>
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function body(pack) { const { signature, ...rest } = pack; return Buffer.from(canonical(rest), 'utf8'); }
function keyId(pub) { return crypto.createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16); }

function loadKeys() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'payroll', 'award-pack.keys.ts'), 'utf8');
  const out = {};
  for (const m of src.matchAll(/'([0-9a-f]{16})':\s*`(-----BEGIN PUBLIC KEY-----[^`]+-----END PUBLIC KEY-----)`/g)) out[m[1]] = crypto.createPublicKey(m[2]);
  return out;
}

const [, , cmd, file, keyFile] = process.argv;
if (!cmd || !file) { console.log('node db/award-pack.js sign <pack.json> <private-key.pem>\nnode db/award-pack.js verify <pack.json>'); process.exit(2); }
const pack = JSON.parse(fs.readFileSync(file, 'utf8'));
if (cmd === 'sign') {
  const priv = crypto.createPrivateKey(fs.readFileSync(keyFile));
  const pub = crypto.createPublicKey(priv);
  const sig = crypto.sign(null, body(pack), priv);
  pack.signature = { keyId: keyId(pub), alg: 'Ed25519', value: sig.toString('base64') };
  fs.writeFileSync(file, JSON.stringify(pack, null, 2) + '\n');
  console.log(`Signed ${path.basename(file)} with key ${pack.signature.keyId}.`);
} else if (cmd === 'verify') {
  const keys = loadKeys();
  const s = pack.signature || {};
  const k = keys[s.keyId];
  const ok = !!k && crypto.verify(null, body(pack), k, Buffer.from(String(s.value || ''), 'base64'));
  console.log(ok ? `OK: ${path.basename(file)} is signed by BTC key ${s.keyId}.` : `NOT VALID: ${path.basename(file)} does not check against any BTC key.`);
  process.exit(ok ? 0 : 1);
} else { console.log('Unknown command.'); process.exit(2); }
