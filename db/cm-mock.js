/* =============================================================================
 * cm-mock.js: a stand-in for OpenText Content Manager's Service API, for
 * db/cmlivetest.js. It answers the requests apps/api/src/edrms/cm-client.ts makes,
 * in the shapes the Service API uses, and keeps what it is sent in memory so the
 * test can check it. It can also be told to fail, or to create a record and then
 * lose its reply, which is how retry and recovery are proved.
 *
 * NOT a Content Manager. The acceptance test in CRM-11 is against a council's
 * Content Manager test instance; this proves iConciergeCRM's half before that.
 * ========================================================================== */
const http = require('http');

function parseMultipart(buf, boundary) {
  const out = { fields: {}, files: [] };
  const sep = Buffer.from('--' + boundary);
  let pos = buf.indexOf(sep);
  while (pos >= 0) {
    const start = pos + sep.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(sep, start);
    if (next < 0) break;
    const part = buf.slice(start + 2, next - 2); // skip CRLF after boundary, trim CRLF before next
    const headEnd = part.indexOf('\r\n\r\n');
    const head = part.slice(0, headEnd).toString();
    const body = part.slice(headEnd + 4);
    const name = /name="([^"]*)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    const type = /Content-Type:\s*([^\r\n]+)/i.exec(head)?.[1];
    if (filename !== undefined) out.files.push({ name, filename, type, bytes: body });
    else if (name) out.fields[name] = body.toString('utf8');
    pos = next;
  }
  return out;
}

function startCmMock({ username = 'svc_iconcierge', password = 'Cm-Pass-2026!', base = '/ContentManager/ServiceAPI' } = {}) {
  const state = {
    records: [], nextUri: 1000, failNext: 0, failStatus: 503, loseReplyNext: 0, calls: [],
    seed(rec) { const r = { Uri: state.nextUri++, ...rec }; state.records.push(r); return r; },
  };
  const number = (r) => r.RecordNumber;
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const shape = (r) => ({
    TrimType: 'Record', Uri: r.Uri, RecordNumber: { Value: r.RecordNumber }, RecordTitle: { Value: r.RecordTitle },
    RecordRecordType: { RecordTypeName: { Value: r.RecordRecordType } }, RecordSecurity: { Value: r.RecordSecurity || null },
    RecordDateRegistered: { DateTime: r.registered }, RecordExtension: { Value: r.ext || null },
    RecordContainer: r.RecordContainer ? { RecordNumber: { Value: r.RecordContainer } } : null,
  });
  function search(q) {
    const terms = String(q).split(/\s+and\s+/i).map((t) => /^(\w+):"?(.*?)"?$/.exec(t.trim())).filter(Boolean);
    return state.records.filter((r) => terms.every(([, clause, v]) => {
      if (clause === 'uri') return String(r.Uri) === v;
      if (clause === 'externalId') return r.RecordExternalReference === v;
      if (clause === 'container') return r.RecordContainer === v;
      if (clause === 'title') return String(r.RecordTitle || '').toLowerCase().includes(v.toLowerCase());
      return false;
    }));
  }
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      state.calls.push({ method: req.method, path: u.pathname, q: u.searchParams.get('q') });
      const auth = req.headers.authorization || '';
      if (auth !== 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')) return json(res, 401, { ResponseStatus: { ErrorCode: 'Unauthorized', Message: 'Bad credential' } });
      if (!u.pathname.startsWith(base)) return json(res, 404, { ResponseStatus: { ErrorCode: 'NotFound', Message: 'No such path' } });
      const path = u.pathname.slice(base.length);
      if (state.failNext > 0 && !(req.method === 'GET' && path === '/Record')) { state.failNext--; return json(res, state.failStatus, { ResponseStatus: { ErrorCode: 'Busy', Message: 'Content Manager is busy' } }); }
      if (req.method === 'GET' && path === '/Record') {
        const found = search(u.searchParams.get('q') || '');
        return json(res, 200, { Results: found.map(shape), TotalResults: found.length, ResponseStatus: {} });
      }
      if (req.method === 'POST' && path === '/Record') {
        const m = /boundary=(.+)$/.exec(req.headers['content-type'] || '');
        if (!m) return json(res, 400, { ResponseStatus: { ErrorCode: 'BadRequest', Message: 'Expected multipart' } });
        const form = parseMultipart(Buffer.concat(chunks), m[1]);
        const f = form.fields;
        if (!f.RecordTitle || !f.RecordRecordType) return json(res, 400, { ResponseStatus: { ErrorCode: 'BadRequest', Message: 'RecordTitle and RecordRecordType are required' } });
        if (f.RecordContainer && !state.records.some((r) => r.RecordNumber === f.RecordContainer)) return json(res, 400, { ResponseStatus: { ErrorCode: 'BadRequest', Message: `No container ${f.RecordContainer}` } });
        const isContainer = /File$/.test(f.RecordRecordType);
        const n = state.records.length + 1;
        const file = form.files.find((x) => x.name === 'Files');
        const rec = state.seed({
          RecordNumber: isContainer ? `F26/${n}` : `D26/${n}`, RecordTitle: f.RecordTitle, RecordRecordType: f.RecordRecordType,
          RecordContainer: f.RecordContainer || null, RecordClassification: f.RecordClassification || null, RecordSecurity: f.RecordSecurity || null,
          RecordExternalReference: f.RecordExternalReference || null, RecordDateCreated: f.RecordDateCreated || null,
          fields: Object.fromEntries(Object.entries(f).filter(([k]) => !k.startsWith('Record'))),
          file: file ? { filename: file.filename, type: file.type, bytes: file.bytes } : null,
          ext: file ? String(file.filename).split('.').pop() : null, registered: new Date().toISOString(),
        });
        if (state.loseReplyNext > 0) { state.loseReplyNext--; return json(res, 500, { ResponseStatus: { ErrorCode: 'Timeout', Message: 'The reply was lost' } }); }
        return json(res, 200, { Results: [shape(rec)], TotalResults: 1, ResponseStatus: {} });
      }
      const one = /^\/Record\/(\d+)(\/File\/document)?$/.exec(path);
      if (req.method === 'GET' && one) {
        const r = state.records.find((x) => String(x.Uri) === one[1]);
        if (!r) return json(res, 404, { ResponseStatus: { ErrorCode: 'NotFound', Message: 'No such record' } });
        if (!one[2]) return json(res, 200, { Results: [shape(r)], TotalResults: 1, ResponseStatus: {} });
        if (!r.file) return json(res, 404, { ResponseStatus: { ErrorCode: 'NoDocument', Message: 'No electronic document' } });
        res.writeHead(200, { 'Content-Type': r.file.type || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${r.file.filename}"` });
        return res.end(r.file.bytes);
      }
      return json(res, 404, { ResponseStatus: { ErrorCode: 'NotFound', Message: 'No such route' } });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ state, url: `http://127.0.0.1:${port}${base}`, close: () => new Promise((r) => server.close(r)), username, password });
  }));
}

module.exports = { startCmMock };
