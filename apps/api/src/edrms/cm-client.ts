/* =============================================================================
 * cm-client.ts: the calls iConciergeCRM makes to OpenText Content Manager's
 * Service API (BTC-SPEC-CRM-001, CRM-11).
 *
 * Everything that knows what a Service API request looks like is in THIS file,
 * so checking iConciergeCRM against a council's Content Manager version means
 * reading one file, and a change for a version that spells something
 * differently is made in one place. The shapes are the Service API's REST
 * conventions:
 *
 *   create   POST   {base}/Record?format=json&properties=RecordNumber
 *            multipart/form-data: the record's properties by their Service API
 *            names (RecordTitle, RecordRecordType, RecordContainer,
 *            RecordClassification, RecordSecurity, RecordExternalReference,
 *            RecordDateCreated), additional fields by their own names, and the
 *            document as the "Files" part. One request: the record and its
 *            document arrive together or not at all.
 *   search   GET    {base}/Record?q=<Content Manager search>&format=json&properties=...&pageSize=n
 *   read     GET    {base}/Record/{uri}?format=json&properties=...
 *   document GET    {base}/Record/{uri}/File/document
 *
 * Results come back as { Results: [ { Uri, RecordNumber: { Value } ... } ],
 * TotalResults, ResponseStatus: { ErrorCode, Message } }. Property values are
 * sometimes bare and sometimes { Value }, depending on the property and the
 * version, so `val()` reads both.
 *
 * WHAT THIS FILE NEVER DOES: put the credential anywhere but the Authorization
 * header, follow a redirect to another host, or return an error message that
 * carries the credential or the address's query string.
 * ===========================================================================*/

export type CmAuth = { kind: 'basic'; username: string; secret: string } | { kind: 'bearer'; secret: string };

export type CmConn = {
  baseUrl: string;
  auth: CmAuth;
  timeoutMs: number;
  /** Injected in tests; the global fetch otherwise. */
  fetchImpl?: typeof fetch;
};

export class CmError extends Error {
  constructor(message: string, readonly status: number | null, readonly retryable: boolean) { super(message); }
}

export type CmRecord = {
  uri: string;
  number: string | null;
  title: string | null;
  recordType: string | null;
  security: string | null;
  dateRegistered: string | null;
  extension: string | null;
  container: string | null;
};

/** A property value, bare or wrapped. */
function val(v: any): any {
  if (v == null) return null;
  if (typeof v === 'object' && 'Value' in v) return v.Value;
  if (typeof v === 'object' && 'StringValue' in v) return v.StringValue;
  return v;
}
const str = (v: any): string | null => { const x = val(v); return x == null || x === '' ? null : String(x); };

export function toRecord(r: any): CmRecord {
  return {
    uri: String(val(r?.Uri) ?? ''),
    number: str(r?.RecordNumber),
    title: str(r?.RecordTitle),
    recordType: str(r?.RecordRecordType?.RecordTypeName ?? r?.RecordRecordType),
    security: str(r?.RecordSecurity),
    dateRegistered: str(r?.RecordDateRegistered?.DateTime ?? r?.RecordDateRegistered),
    extension: str(r?.RecordExtension),
    container: str(r?.RecordContainer?.RecordNumber ?? r?.RecordContainer),
  };
}

const PROPS = 'RecordNumber,RecordTitle,RecordRecordType,RecordSecurity,RecordDateRegistered,RecordExtension,RecordContainer';

function authHeader(a: CmAuth): string {
  return a.kind === 'basic'
    ? 'Basic ' + Buffer.from(`${a.username}:${a.secret}`, 'utf8').toString('base64')
    : 'Bearer ' + a.secret;
}

/** The address with nothing secret in it, for messages and the call log. */
function shown(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return '(the Service API)'; }
}

async function call(conn: CmConn, method: string, path: string, body?: any): Promise<{ status: number; json: any; res: Response }> {
  const url = conn.baseUrl.replace(/\/+$/, '') + path;
  const f = conn.fetchImpl || fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), conn.timeoutMs);
  let res: Response;
  try {
    res = await f(url, {
      method,
      headers: { Authorization: authHeader(conn.auth), Accept: 'application/json', ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
      body: body == null ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      redirect: 'manual',
      signal: ctl.signal,
    });
  } catch (e: any) {
    const why = e?.name === 'AbortError' ? `did not answer within ${Math.round(conn.timeoutMs / 1000)} seconds`
      : e?.code === 'LGERP_OUTBOUND_BLOCKED' ? 'is blocked in this environment (see LGERP_TEST_ALLOW_HOSTS)'
      : `could not be reached (${String(e?.cause?.code || e?.code || e?.message || 'network error').slice(0, 80)})`;
    throw new CmError(`Content Manager at ${shown(url)} ${why}.`, null, true);
  } finally {
    clearTimeout(timer);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new CmError(`Content Manager answered with a redirect (${res.status}). iConciergeCRM does not follow redirects with a credential attached; set CM_SERVICEAPI_URL to the address it redirects to.`, res.status, false);
  }
  let json: any = null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('json')) { try { json = await res.json(); } catch { json = null; } }
  if (!res.ok) {
    const msg = str(json?.ResponseStatus?.Message) || str(json?.Message) || res.statusText || 'error';
    const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    const what = res.status === 401 ? 'refused the credential (401). Check the user name and password, or the token, in the connector settings'
      : res.status === 403 ? 'refused: this Content Manager user may not do that (403). Check its permissions on the record type and container'
      : `answered ${res.status}: ${msg.slice(0, 300)}`;
    throw new CmError(`Content Manager ${what}.`, res.status, retryable);
  }
  const err = json?.ResponseStatus?.ErrorCode;
  if (err) throw new CmError(`Content Manager reported ${err}: ${String(str(json?.ResponseStatus?.Message) || '').slice(0, 300)}`, res.status, false);
  return { status: res.status, json, res };
}

/** Prove the address, the credential and the search all work. Creates nothing. */
export async function cmPing(conn: CmConn): Promise<{ ok: true; ms: number }> {
  const t = Date.now();
  await call(conn, 'GET', `/Record?q=${encodeURIComponent('uri:0')}&format=json&pageSize=1&properties=RecordNumber`);
  return { ok: true, ms: Date.now() - t };
}

export type CmCreate = {
  title: string;
  recordType: string;
  container?: string | null;
  classification?: string | null;
  security?: string | null;
  externalReference: string;
  dateCreated?: string | null;
  fields?: Record<string, string>;
  file?: { bytes: Buffer; fileName: string; mimeType: string } | null;
};

/** Create one record, with its document when there is one. */
export async function cmCreateRecord(conn: CmConn, r: CmCreate): Promise<CmRecord & { status: number }> {
  const form = new FormData();
  form.append('RecordTitle', r.title.slice(0, 254));
  form.append('RecordRecordType', r.recordType);
  if (r.container) form.append('RecordContainer', r.container);
  if (r.classification) form.append('RecordClassification', r.classification);
  if (r.security) form.append('RecordSecurity', r.security);
  form.append('RecordExternalReference', r.externalReference);
  if (r.dateCreated) form.append('RecordDateCreated', r.dateCreated);
  for (const [k, v] of Object.entries(r.fields || {})) if (v != null && String(v) !== '') form.append(k, String(v));
  if (r.file) form.append('Files', new Blob([r.file.bytes], { type: r.file.mimeType || 'application/octet-stream' }), r.file.fileName || 'document');
  const { json, status } = await call(conn, 'POST', `/Record?format=json&properties=${PROPS}`, form);
  const first = Array.isArray(json?.Results) ? json.Results[0] : null;
  const rec = first ? toRecord(first) : null;
  if (!rec || !rec.uri || !rec.number) {
    throw new CmError('Content Manager answered without a record number, so the record cannot be treated as created. Nothing was marked captured.', status, true);
  }
  return { ...rec, status };
}

/** A Content Manager search, in Content Manager's own search language. */
export async function cmSearch(conn: CmConn, q: string, pageSize = 50): Promise<{ total: number; records: CmRecord[] }> {
  const { json } = await call(conn, 'GET', `/Record?q=${encodeURIComponent(q)}&format=json&pageSize=${Math.max(1, Math.min(200, pageSize))}&properties=${PROPS}`);
  const list = Array.isArray(json?.Results) ? json.Results.map(toRecord).filter((r: CmRecord) => r.uri) : [];
  return { total: Number(json?.TotalResults ?? list.length) || list.length, records: list };
}

export async function cmGetRecord(conn: CmConn, uri: string): Promise<CmRecord | null> {
  if (!/^\d{1,19}$/.test(uri)) return null;
  const { json } = await call(conn, 'GET', `/Record/${uri}?format=json&properties=${PROPS}`);
  const first = Array.isArray(json?.Results) ? json.Results[0] : null;
  return first ? toRecord(first) : null;
}

/** The record's document, as bytes, with what Content Manager says it is. */
export async function cmDownload(conn: CmConn, uri: string): Promise<{ bytes: Buffer; contentType: string; fileName: string | null }> {
  if (!/^\d{1,19}$/.test(uri)) throw new CmError('That is not a Content Manager record.', 400, false);
  const { res } = await call(conn, 'GET', `/Record/${uri}/File/document`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const cd = res.headers.get('content-disposition') || '';
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  return { bytes, contentType: res.headers.get('content-type') || 'application/octet-stream', fileName: m ? decodeURIComponent(m[1]) : null };
}

/** A value safe to put inside a quoted Content Manager search term. */
export function cmQuote(v: string): string {
  return '"' + String(v).replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) + '"';
}
