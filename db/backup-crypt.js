#!/usr/bin/env node
'use strict';
/**
 * ENCRYPTED BACKUPS (WP18.03, BR-E01; RUNBOOK section 7).
 *
 *   node db/backup-crypt.js encrypt <file>          encrypts the dump in place
 *   node db/backup-crypt.js decrypt <file> <out>    writes the plain dump to <out>
 *   node db/backup-crypt.js is-encrypted <file>     exit 0 if encrypted, 3 if not
 *   node db/backup-crypt.js self-test               round trip and tamper check
 *
 * AES-256-GCM, with a key derived (HKDF-SHA256, its own label) from the active
 * key in the same keyring that seals the stored credentials:
 * %PROGRAMDATA%\LGERP\secret-keyring.json, or LGERP_SECRET_KEY /
 * LGERP_SECRET_KEY_FILE where a council supplies its own. One thing to keep
 * safe and separate, not two. The file names the key it was made with (the
 * same 12 character key id the System Health and secrets screens show), so a
 * dump made before a key rotation still opens while the old key is in the
 * keyring.
 *
 * File layout:  "LGERPBK1" | key id (12 bytes) | salt (16) | iv (12) | ciphertext | tag (16)
 *
 * The dump keeps its .dump name, so rotation, Restore.bat and Restore-Test.bat
 * find it as before; they ask is-encrypted and decrypt to a temporary file
 * first. A file that has been altered fails its tag and is refused.
 *
 * No dependencies beyond Node's own crypto.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');

const MAGIC = Buffer.from('LGERPBK1');
const HEAD = MAGIC.length + 12 + 16 + 12;
const TAG = 16;

function keyId(key) { return crypto.createHash('sha256').update('lgerp-secret-key-id').update(key).digest('hex').slice(0, 12); }
function parseKey(raw) {
  const s = String(raw || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  try { const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); if (b.length === 32) return b; } catch { /* no */ }
  return null;
}
function keyringPath() {
  if (process.env.LGERP_SECRET_KEY_FILE) return process.env.LGERP_SECRET_KEY_FILE.trim();
  if (process.platform === 'win32') return path.join(process.env.PROGRAMDATA || process.env.ALLUSERSPROFILE || process.cwd(), 'LGERP', 'secret-keyring.json');
  return path.join(process.env.HOME || process.cwd(), '.lgerp', 'secret-keyring.json');
}
/** Every key this machine has, active first, as the API's vault orders them. */
function loadKeys() {
  const keys = [];
  const env = parseKey(process.env.LGERP_SECRET_KEY || '');
  if (env) keys.push(env);
  const p = keyringPath();
  if (fs.existsSync(p)) {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (const k of parsed?.keys ?? []) { const m = parseKey(k?.key); if (m && !keys.some((x) => x.equals(m))) keys.push(m); }
  }
  return keys;
}
function derive(master, salt) { return Buffer.from(crypto.hkdfSync('sha256', master, salt, 'lgerp-backup-v1', 32)); }

function isEncrypted(file) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(MAGIC.length); fs.readSync(fd, b, 0, b.length, 0); return b.equals(MAGIC); }
  finally { fs.closeSync(fd); }
}

async function encryptFile(src, dst, keys = loadKeys()) {
  if (!keys.length) throw new Error(`No encryption key: the keyring ${keyringPath()} was not found and LGERP_SECRET_KEY is not set. Start LGERP once so it creates the keyring.`);
  const master = keys[0];
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(master, salt), iv);
  const out = fs.createWriteStream(dst);
  out.write(Buffer.concat([MAGIC, Buffer.from(keyId(master), 'ascii'), salt, iv]));
  await pipeline(fs.createReadStream(src), cipher, out, { end: false }).catch(async (e) => { out.destroy(); throw e; });
  await new Promise((res, rej) => out.end(cipher.getAuthTag(), (e) => (e ? rej(e) : res())));
  return { keyId: keyId(master) };
}

async function decryptFile(src, dst, keys = loadKeys()) {
  const size = fs.statSync(src).size;
  if (size < HEAD + TAG) throw new Error('This file is too short to be an encrypted LGERP backup.');
  const fd = fs.openSync(src, 'r');
  const head = Buffer.alloc(HEAD), tag = Buffer.alloc(TAG);
  fs.readSync(fd, head, 0, HEAD, 0); fs.readSync(fd, tag, 0, TAG, size - TAG); fs.closeSync(fd);
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This file is not an encrypted LGERP backup.');
  const id = head.subarray(MAGIC.length, MAGIC.length + 12).toString('ascii');
  const salt = head.subarray(MAGIC.length + 12, MAGIC.length + 28), iv = head.subarray(MAGIC.length + 28, HEAD);
  const master = keys.find((k) => keyId(k) === id);
  if (!master) throw new Error(`This backup was encrypted with key ${id}, which is not in the keyring on this machine (${keyringPath()}). Put back the keyring copy that holds it.`);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derive(master, salt), iv);
  decipher.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(src, { start: HEAD, end: size - TAG - 1 }), decipher, fs.createWriteStream(dst));
  } catch (e) {
    try { fs.unlinkSync(dst); } catch { /* gone */ }
    throw new Error(/auth|unable to authenticate/i.test(String(e?.message)) ? 'This backup has been altered or damaged since it was made, so it was refused.' : (e?.message || String(e)));
  }
  return { keyId: id };
}

module.exports = { isEncrypted, encryptFile, decryptFile, loadKeys, keyringPath, keyId };

if (require.main === module) {
  (async () => {
    const [cmd, a, b] = process.argv.slice(2);
    try {
      if (cmd === 'is-encrypted') process.exit(isEncrypted(a) ? 0 : 3);
      if (cmd === 'encrypt') {
        if (isEncrypted(a)) { console.log('Already encrypted.'); return; }
        const tmp = a + '.enc-tmp';
        const r = await encryptFile(a, tmp);
        // Prove it opens before the plain copy is removed.
        const check = a + '.dec-check';
        await decryptFile(tmp, check);
        const same = crypto.createHash('sha256').update(fs.readFileSync(check)).digest('hex') === crypto.createHash('sha256').update(fs.readFileSync(a)).digest('hex');
        fs.unlinkSync(check);
        if (!same) { fs.unlinkSync(tmp); throw new Error('The encrypted copy did not decrypt to the same bytes, so the plain backup was kept.'); }
        fs.renameSync(tmp, a);
        console.log(`Encrypted with key ${r.keyId}.`);
        return;
      }
      if (cmd === 'decrypt') { const r = await decryptFile(a, b); console.log(`Decrypted (key ${r.keyId}).`); return; }
      if (cmd === 'self-test') {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lgerp-bk-'));
        const keys = [crypto.randomBytes(32), crypto.randomBytes(32)];
        const plain = path.join(dir, 'p'), enc = path.join(dir, 'e'), back = path.join(dir, 'b');
        fs.writeFileSync(plain, crypto.randomBytes(3 * 1024 * 1024 + 17));
        await encryptFile(plain, enc, [keys[1], keys[0]]);
        await decryptFile(enc, back, keys);
        const ok1 = fs.readFileSync(back).equals(fs.readFileSync(plain));
        const buf = fs.readFileSync(enc); buf[HEAD + 1000] ^= 1; fs.writeFileSync(enc, buf);
        let refused = false; try { await decryptFile(enc, back, keys); } catch { refused = true; }
        fs.rmSync(dir, { recursive: true, force: true });
        console.log(ok1 && refused ? 'self-test ok' : `self-test FAILED (roundtrip ${ok1}, tamper refused ${refused})`);
        process.exit(ok1 && refused ? 0 : 1);
      }
      console.log('Usage: node db/backup-crypt.js encrypt <file> | decrypt <file> <out> | is-encrypted <file> | self-test');
      process.exit(2);
    } catch (e) { console.error(e?.message || String(e)); process.exit(1); }
  })();
}
