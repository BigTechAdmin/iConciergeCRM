import * as crypto from 'crypto';
import { deflateSync } from 'zlib';

/* =============================================================================
 * TICKET OUTPUTS WITH NO LIBRARY: a thermal printer's ESC/POS bytes, an Apple
 * Wallet pass (a zip with a PKCS#7 signature), and a Google Wallet save link
 * (a signed JWT). BR-T5 and BR-T7.
 * ========================================================================== */

/* ---- ESC/POS, the command set nearly every thermal ticket printer speaks
 * (Epson's, copied by Star, Bixolon, Citizen and the rest). Text is plain
 * ASCII so a printer's code page cannot garble it. ------------------------- */
export function escpos(lines: Array<{ text: string; bold?: boolean; big?: boolean; center?: boolean }>, qr: string, width: 58 | 80 = 80): Buffer {
  const out: number[] = [];
  const push = (...b: number[]) => out.push(...b);
  const text = (s: string) => { for (const ch of s.normalize('NFKD').replace(/[^\x20-\x7e]/g, '')) out.push(ch.charCodeAt(0)); };
  const cols = width === 58 ? 32 : 48;
  push(0x1b, 0x40);                                   // initialise
  for (const l of lines) {
    push(0x1b, 0x61, l.center ? 1 : 0);              // align
    push(0x1b, 0x45, l.bold ? 1 : 0);                // bold
    push(0x1d, 0x21, l.big ? 0x11 : 0x00);           // double size
    for (let i = 0; i < l.text.length; i += cols) { text(l.text.slice(i, i + cols)); push(0x0a); }
  }
  push(0x1b, 0x61, 1);
  const data = Buffer.from(qr, 'ascii');
  const size = width === 58 ? 6 : 8;
  push(0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00);            // QR model 2
  push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, size);                  // module size
  push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31);                  // error correction M
  const len = data.length + 3;
  push(0x1d, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...data); // store
  push(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);                  // print
  push(0x0a, 0x0a, 0x0a);
  push(0x1d, 0x56, 0x42, 0x00);                                     // partial cut
  return Buffer.from(out);
}

/* ---- A minimal PNG (one colour), for the icon a wallet pass must carry. -- */
const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf: Buffer) { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ---- A zip, stored (no compression), which is what a .pkpass is. -------- */
export function zipStore(files: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'); const crc = crc32(f.data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(f.data.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, f.data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(f.data.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

/* ---- DER, enough to write a PKCS#7 detached signature. ------------------ */
const derLen = (n: number) => n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : n < 0x10000 ? Buffer.from([0x82, n >> 8, n & 0xff]) : Buffer.from([0x83, n >> 16, (n >> 8) & 0xff, n & 0xff]);
const der = (tag: number, ...content: Buffer[]) => { const c = Buffer.concat(content); return Buffer.concat([Buffer.from([tag]), derLen(c.length), c]); };
const seq = (...c: Buffer[]) => der(0x30, ...c);
const set = (...c: Buffer[]) => der(0x31, ...c);
const oid = (s: string) => { const p = s.split('.').map(Number); const out = [40 * p[0] + p[1]]; for (const v of p.slice(2)) { const b: number[] = []; let x = v; b.unshift(x & 0x7f); while ((x >>= 7)) b.unshift((x & 0x7f) | 0x80); out.push(...b); } return der(0x06, Buffer.from(out)); };
const int = (n: number) => der(0x02, Buffer.from([n]));
const nul = () => Buffer.from([0x05, 0x00]);
const utc = (d: Date) => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z', 'ascii'));
function items(buf: Buffer, start = 0, end = buf.length) {
  const out: Array<{ tag: number; start: number; hdr: number; len: number }> = []; let i = start;
  while (i < end) { const tag = buf[i]; let len = buf[i + 1]; let hdr = 2; if (len & 0x80) { const n = len & 0x7f; len = 0; for (let k = 0; k < n; k++) len = len * 256 + buf[i + 2 + k]; hdr = 2 + n; } out.push({ tag, start: i, hdr, len }); i += hdr + len; }
  return out;
}
const raw = (b: Buffer, x: { start: number; hdr: number; len: number }) => b.subarray(x.start, x.start + x.hdr + x.len);
/** The issuer Name and serial number of a certificate, as DER. */
export function issuerAndSerial(certDer: Buffer) {
  const cert = items(certDer)[0];
  const tbs = items(certDer, cert.start + cert.hdr, cert.start + cert.hdr + cert.len)[0];
  const f = items(certDer, tbs.start + tbs.hdr, tbs.start + tbs.hdr + tbs.len);
  const k = f[0].tag === 0xa0 ? 1 : 0;
  return { serial: raw(certDer, f[k]), issuer: raw(certDer, f[k + 2]) };
}
/** PKCS#7 SignedData, detached, SHA-256 with RSA, signed attributes. */
export function pkcs7Detached(content: Buffer, certPem: string, keyPem: string | crypto.KeyObject, extraCertsPem: string[] = []): Buffer {
  const toDer = (pem: string) => new crypto.X509Certificate(pem).raw;
  const signer = toDer(certPem);
  const { serial, issuer } = issuerAndSerial(signer);
  const sha256 = oid('2.16.840.1.101.3.4.2.1');
  const attrs = [
    seq(oid('1.2.840.113549.1.9.3'), set(oid('1.2.840.113549.1.7.1'))),
    seq(oid('1.2.840.113549.1.9.5'), set(utc(new Date()))),
    seq(oid('1.2.840.113549.1.9.4'), set(der(0x04, crypto.createHash('sha256').update(content).digest()))),
  ];
  const signedAttrsSet = set(...attrs);
  const signature = crypto.sign('sha256', signedAttrsSet, typeof keyPem === 'string' ? crypto.createPrivateKey(keyPem) : keyPem);
  const signerInfo = seq(int(1), seq(issuer, serial), seq(sha256, nul()), der(0xa0, ...attrs), seq(oid('1.2.840.113549.1.1.1'), nul()), der(0x04, signature));
  const certs = der(0xa0, signer, ...extraCertsPem.map(toDer));
  const signedData = seq(int(1), set(seq(sha256, nul())), seq(oid('1.2.840.113549.1.7.1')), certs, set(signerInfo));
  return seq(oid('1.2.840.113549.1.7.2'), der(0xa0, signedData));
}

/* ---- Google Wallet: a "save to Google Wallet" link is a JWT signed with the
 * council's service account. Nothing is sent to Google until the holder taps it. */
export function googleSaveLink(serviceAccount: { client_email: string; private_key: string }, payload: any) {
  const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({ iss: serviceAccount.client_email, aud: 'google', typ: 'savetowallet', iat: Math.floor(Date.now() / 1000), origins: [], payload });
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), crypto.createPrivateKey(serviceAccount.private_key)).toString('base64url');
  return `https://pay.google.com/gp/v/save/${head}.${body}.${sig}`;
}
