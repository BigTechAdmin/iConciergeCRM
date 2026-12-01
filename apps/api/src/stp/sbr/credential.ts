import { BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';

/* =============================================================================
 * THE MACHINE CREDENTIAL that signs what LGERP sends to the ATO.
 *
 * Under the ATO's cloud software authentication and authorisation model, the
 * software provider (BTC) holds one machine credential and signs every
 * council's lodgement with it; each council notifies the ATO, through Online
 * services for business, that BTC's software (by its software ID) lodges for
 * it. The council does not need a credential of its own.
 *
 * Two forms are read:
 *   - the keystore file the ATO issues through Relationship Authorisation
 *     Manager (an XML file holding the encrypted private key and the
 *     certificate chain), with its password;
 *   - a certificate and private key as PEM text (for the test environment or
 *     a credential exported from the keystore).
 * The private key is decrypted only in memory, only when a message is being
 * signed; the file and password are sealed in the database (secret-vault).
 * ========================================================================== */
export type Credential = { key: crypto.KeyObject; certDer: Buffer; cert: crypto.X509Certificate; subject: string; abn: string | null; notAfter: string; fingerprint: string };

/** The certificates inside a PKCS#7 (.p7c) structure, read with a minimal DER
 *  walker rather than a library. */
function derItems(buf: Buffer, start = 0, end = buf.length): Array<{ tag: number; start: number; hdr: number; len: number }> {
  const out: Array<{ tag: number; start: number; hdr: number; len: number }> = [];
  let i = start;
  while (i < end) {
    const tag = buf[i]; let len = buf[i + 1]; let hdr = 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let k = 0; k < n; k++) len = len * 256 + buf[i + 2 + k]; hdr = 2 + n; }
    out.push({ tag, start: i, hdr, len });
    i += hdr + len;
  }
  return out;
}
export function certsFromPkcs7(der: Buffer): Buffer[] {
  const top = derItems(der)[0];                                   // ContentInfo SEQUENCE
  const ci = derItems(der, top.start + top.hdr, top.start + top.hdr + top.len);
  const explicit = ci.find((x) => x.tag === 0xa0);                // [0] EXPLICIT content
  if (!explicit) return [];
  const sd = derItems(der, explicit.start + explicit.hdr, explicit.start + explicit.hdr + explicit.len)[0]; // SignedData
  const parts = derItems(der, sd.start + sd.hdr, sd.start + sd.hdr + sd.len);
  const certSet = parts.find((x) => x.tag === 0xa0);              // [0] IMPLICIT certificates
  if (!certSet) return [];
  return derItems(der, certSet.start + certSet.hdr, certSet.start + certSet.hdr + certSet.len).filter((x) => x.tag === 0x30).map((x) => der.subarray(x.start, x.start + x.hdr + x.len));
}

function finish(key: crypto.KeyObject, certDer: Buffer): Credential {
  const cert = new crypto.X509Certificate(certDer);
  if (!cert.checkPrivateKey(key)) throw new BadRequestException('The private key does not belong to the certificate in this credential.');
  const abn = (cert.subject.match(/(?:serialNumber|SERIALNUMBER|OU)\s*=\s*.*?(\d{11})/) || cert.subject.match(/(\d{11})/) || [])[1] || null;
  return { key, certDer, cert, subject: cert.subject.replace(/\n/g, ', '), abn, notAfter: new Date(cert.validTo).toISOString().slice(0, 10), fingerprint: cert.fingerprint256 };
}

/** The ATO keystore: <credential> elements with the certificate chain as a
 *  base64 PKCS#7 and the private key as a base64, password-encrypted PKCS#8. */
export function readAtoKeystore(xml: string, password: string, alias?: string | null): Credential {
  const creds = Array.from(xml.matchAll(/<credential\b([^>]*)>([\s\S]*?)<\/credential>/g)).map((m) => ({ attrs: m[1], body: m[2] }));
  if (!creds.length) throw new BadRequestException('That file is not an ATO keystore: it has no credential in it.');
  const pick = alias ? creds.find((c) => c.attrs.includes(alias) || c.body.includes(`<name>${alias}</name>`)) : creds[0];
  if (!pick) throw new BadRequestException(`The keystore has no credential named ${alias}.`);
  const tag = (n: string) => (pick.body.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`)) || [])[1]?.replace(/\s+/g, '') || '';
  const p7 = tag('publicCertificate'); const pk = tag('protectedPrivateKey') || tag('privateKey');
  if (!p7 || !pk) throw new BadRequestException('The credential in the keystore is missing its certificate or its private key.');
  let key: crypto.KeyObject;
  try { key = crypto.createPrivateKey({ key: Buffer.from(pk, 'base64'), format: 'der', type: 'pkcs8', passphrase: password }); }
  catch { throw new BadRequestException('The keystore password is not right, or the private key could not be read.'); }
  const certs = certsFromPkcs7(Buffer.from(p7, 'base64'));
  const leaf = certs.find((c) => { try { return new crypto.X509Certificate(c).checkPrivateKey(key); } catch { return false; } });
  if (!leaf) throw new BadRequestException('None of the certificates in the keystore belongs to its private key.');
  return finish(key, leaf);
}

/** A certificate and private key as PEM text, the key optionally encrypted. */
export function readPem(pem: string, password?: string | null): Credential {
  const certPem = (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/) || [])[0];
  const keyPem = (pem.match(/-----BEGIN (?:ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:ENCRYPTED )?PRIVATE KEY-----/) || [])[0];
  if (!certPem || !keyPem) throw new BadRequestException('Give the certificate and its private key, both as PEM text.');
  let key: crypto.KeyObject;
  try { key = crypto.createPrivateKey(password ? { key: keyPem, passphrase: password } : keyPem); }
  catch { throw new BadRequestException('The private key could not be read. If it is encrypted, give its password.'); }
  return finish(key, new crypto.X509Certificate(certPem).raw);
}

export function readCredential(format: string, blob: string, password: string | null, alias?: string | null): Credential {
  if (format === 'ato_keystore') return readAtoKeystore(blob, password || '', alias);
  if (format === 'pem') return readPem(blob, password);
  throw new BadRequestException('The credential is an ATO keystore file or PEM text.');
}
