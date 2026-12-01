import { createHash, createHmac } from 'crypto';
import { Readable } from 'node:stream';
import { fetchWithTimeout } from '../common/http-client';

/**
 * A minimal S3-compatible client: PUT, GET, DELETE, signed with AWS Signature
 * Version 4.
 *
 * Written by hand rather than pulled from `@aws-sdk` on purpose. LGERP is
 * delivered as a zip and installed against a council's own machine, sometimes
 * without general internet access; every new runtime dependency is a deployment
 * risk, and the AWS SDK is a large one for three HTTP verbs. SigV4 is a well
 * specified, stable algorithm and this is the whole of it.
 *
 * "S3-compatible" is the point: this works against AWS S3, MinIO (which councils
 * can run on their own hardware), Cloudflare R2, Wasabi, and anything else
 * speaking the same API — so choosing object storage does not mean choosing a
 * cloud vendor.
 */
export type S3Config = {
  endpoint: string;          // https://s3.ap-southeast-2.amazonaws.com, or a MinIO URL
  region: string;            // ap-southeast-2
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style addressing (bucket in the path). MinIO usually needs this. */
  forcePathStyle?: boolean;
  timeoutMs?: number;
};

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** Percent-encode for a URI path, leaving the separators alone. */
function encodePath(path: string): string {
  return path.split('/').map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())).join('/');
}

export class ObjectStore {
  constructor(private readonly cfg: S3Config) {}

  private url(key: string): { href: string; host: string; path: string } {
    const base = new URL(this.cfg.endpoint.replace(/\/+$/, ''));
    const encodedKey = encodePath(key.replace(/^\/+/, ''));
    if (this.cfg.forcePathStyle) {
      const path = `/${encodeURIComponent(this.cfg.bucket)}/${encodedKey}`;
      return { href: `${base.origin}${path}`, host: base.host, path };
    }
    const host = `${this.cfg.bucket}.${base.host}`;
    const path = `/${encodedKey}`;
    return { href: `${base.protocol}//${host}${path}`, host, path };
  }

  /**
   * Build the Authorization header for one request.
   *
   * The canonical request must describe EXACTLY what goes on the wire — same
   * path encoding, same header set, same payload hash — or the service rejects
   * the signature with an error that says nothing useful about which part
   * disagreed. That is why the header list is built once and reused for both the
   * canonical request and the actual fetch.
   */
  private sign(method: string, path: string, host: string, payloadHash: string, extraHeaders: Record<string, string> = {}, canonicalQuery = '') {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');    // 20260831T061500Z
    const dateStamp = amzDate.slice(0, 8);

    const headers: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v])),
    };
    const signedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = signedHeaderNames.map((k) => `${k}:${String(headers[k]).trim()}\n`).join('');
    const signedHeaders = signedHeaderNames.join(';');

    // The canonical query string must be sorted by parameter name and encoded
    // the same way it appears on the wire. It is empty for PUT/GET/DELETE of a
    // single object and non-empty only for ListObjectsV2 — which is why this
    // parameter exists at all, and why it is built by the one caller that needs
    // it rather than assembled from a URL here.
    const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmac(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.cfg.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const { href, host, path } = this.url(key);
    const headers = this.sign('PUT', path, host, sha256Hex(body), { 'content-type': contentType || 'application/octet-stream' });
    const res = await fetchWithTimeout(href, {
      method: 'PUT', body: new Uint8Array(body), headers, timeoutMs: this.cfg.timeoutMs ?? 30_000,
    });
    if (!res.ok) throw new Error(`Object storage rejected the upload (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  }

  async get(key: string): Promise<Buffer> {
    const { href, host, path } = this.url(key);
    const headers = this.sign('GET', path, host, EMPTY_SHA256);
    const res = await fetchWithTimeout(href, { method: 'GET', headers, timeoutMs: this.cfg.timeoutMs ?? 30_000 });
    if (!res.ok) throw new Error(`Object storage could not return the file (HTTP ${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  /**
   * The same GET, handed back as a stream instead of a Buffer.
   *
   * `get` above reads the whole object into memory before anybody sees a byte of
   * it, which is fine for the consistency sweep (it hashes what it reads) and
   * wrong for a download: a hundred officers each opening a 40 MB scanned DA is
   * four gigabytes of Node heap and an out-of-memory kill. See
   * AttachmentStorageService.openExternal for how this is used and for the one
   * case that still has to buffer (an encrypted file, because AES-GCM is not
   * authenticated until its last byte).
   *
   * THE TIMEOUT STILL APPLIES, AND ONLY TO THE RIGHT PART. `fetchWithTimeout`
   * clears its timer when `fetch` resolves, and `fetch` resolves as soon as the
   * response HEADERS arrive — so the ceiling covers connecting and being
   * answered, which is what can hang, and does not abort a large body halfway
   * through because it took longer than thirty seconds to transfer.
   */
  async getStream(key: string): Promise<{ stream: Readable; size: number | null }> {
    const { href, host, path } = this.url(key);
    const headers = this.sign('GET', path, host, EMPTY_SHA256);
    const res = await fetchWithTimeout(href, { method: 'GET', headers, timeoutMs: this.cfg.timeoutMs ?? 30_000 });
    if (!res.ok) throw new Error(`Object storage could not return the file (HTTP ${res.status})`);
    if (!res.body) throw new Error('Object storage returned a response with no body');
    /* A STORE THAT DOES NOT SAY HOW LONG THE OBJECT IS MUST COME BACK AS `null`.
     *
     * This read `Number(res.headers.get('content-length'))`, and a missing header
     * is `null`, and `Number(null)` is 0 — not NaN. So an absent length became a
     * length of ZERO, which passed the finite check, which made the download
     * declare `Content-Length: 0`, which made Node end the response after no bytes
     * at all. The caller got HTTP 200, a zero-length body and no error: a
     * download that looks complete and contains nothing. Every streamed download
     * from such a store, not an edge case.
     *
     * It is not hypothetical. A GET answered with chunked transfer encoding has no
     * `Content-Length` by definition, and that is ordinary behaviour for a
     * gateway, a proxy in front of a bucket, or a MinIO-compatible store serving a
     * range or a re-encoded object. Reproduced against a stand-in store that
     * answers chunked (db/attachstoretest.js §3): before this change the download
     * arrived as a clean 0-byte file, after it the whole object arrives with no
     * declared length, which is the honest answer.
     *
     * `Number.isInteger` rather than `isFinite`, for the same reason the response
     * helper checks it: a length that is not a whole number of bytes is not a
     * length. `null` is a real answer here — see common/file-response.ts on why a
     * wrong length is worse than none. */
    const header = res.headers.get('content-length');
    const len = header == null || header.trim() === '' ? NaN : Number(header);
    return { stream: Readable.fromWeb(res.body as any), size: Number.isInteger(len) && len >= 0 ? len : null };
  }

  async delete(key: string): Promise<void> {
    const { href, host, path } = this.url(key);
    const headers = this.sign('DELETE', path, host, EMPTY_SHA256);
    const res = await fetchWithTimeout(href, { method: 'DELETE', headers, timeoutMs: this.cfg.timeoutMs ?? 30_000 });
    // S3 returns 204 for a successful delete and 404 for one that was already
    // gone; neither is a problem for a caller that just wants it absent.
    if (!res.ok && res.status !== 404) throw new Error(`Object storage could not delete the file (HTTP ${res.status})`);
  }

  /**
   * Is the object there, and how big is it? A HEAD, so it costs one request and
   * transfers nothing — which is what makes the consistency check cheap enough
   * to run on a schedule over a hundred thousand files.
   *
   * Returns `null` when the object is absent, which is a real answer here rather
   * than an error: "the row points at a file that is not there" is precisely the
   * finding the caller is looking for. Anything else — a timeout, a 403, a DNS
   * failure — throws, because "I could not reach the store" and "the file is
   * gone" must never be reported as the same thing. Confusing them would turn a
   * network blip into a report that a council had lost its documents.
   */
  async head(key: string): Promise<{ size: number } | null> {
    const { href, host, path } = this.url(key);
    const headers = this.sign('HEAD', path, host, EMPTY_SHA256);
    const res = await fetchWithTimeout(href, { method: 'HEAD', headers, timeoutMs: this.cfg.timeoutMs ?? 30_000 });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Object storage could not be asked about the file (HTTP ${res.status})`);
    const len = Number(res.headers.get('content-length'));
    return { size: Number.isFinite(len) ? len : -1 };
  }

  /**
   * One page of ListObjectsV2 under a prefix.
   *
   * Needed for orphan detection — "a file in the bucket that no row points at" —
   * and paged rather than exhaustive because a council's bucket can hold a
   * million objects and the caller must stay bounded. The continuation token is
   * returned as-is for the caller to hand back.
   *
   * The XML is parsed with a regular expression rather than an XML library, for
   * the same reason the SigV4 signing is written out by hand: no new npm
   * dependency. The shape being parsed is two fixed element names in a response
   * defined by the S3 API, not arbitrary documents.
   */
  async list(prefix: string, opts: { maxKeys?: number; token?: string } = {}): Promise<{ keys: Array<{ key: string; size: number }>; next: string | null }> {
    const params: Array<[string, string]> = [
      ['list-type', '2'],
      ['max-keys', String(Math.min(Math.max(opts.maxKeys ?? 1000, 1), 1000))],
      ['prefix', prefix],
    ];
    if (opts.token) params.push(['continuation-token', opts.token]);
    // Sorted by name, each part percent-encoded — the canonical form SigV4
    // requires. It is also exactly what goes on the wire, so the two cannot drift.
    const canonicalQuery = params
      .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as [string, string])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`).join('&');

    const base = new URL(this.cfg.endpoint.replace(/\/+$/, ''));
    const path = this.cfg.forcePathStyle ? `/${encodeURIComponent(this.cfg.bucket)}` : '/';
    const host = this.cfg.forcePathStyle ? base.host : `${this.cfg.bucket}.${base.host}`;
    const href = `${base.protocol}//${host}${path}?${canonicalQuery}`;
    const headers = this.sign('GET', path, host, EMPTY_SHA256, {}, canonicalQuery);
    const res = await fetchWithTimeout(href, { method: 'GET', headers, timeoutMs: this.cfg.timeoutMs ?? 30_000 });
    if (!res.ok) throw new Error(`Object storage could not be listed (HTTP ${res.status})`);
    const xml = await res.text();
    const keys: Array<{ key: string; size: number }> = [];
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const k = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1];
      const s = Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? -1);
      if (k) keys.push({ key: decodeXml(k), size: Number.isFinite(s) ? s : -1 });
    }
    const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
    const next = truncated ? (/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null) : null;
    return { keys, next: next ? decodeXml(next) : null };
  }
}

/** The five predefined XML entities. Keys are council-scoped UUID paths, so in
 *  practice none of them appear — but a key is a string somebody with bucket
 *  access can choose, and decoding what we asked the service to encode is not
 *  optional. */
function decodeXml(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e]);
}
