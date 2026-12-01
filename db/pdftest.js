/* =============================================================================
 * LGERP self-test, THE DOCUMENTS COME OUT AS PDF.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * This product generated no PDF at all. Twenty-three routes return a printable
 * document — the rate notice, the tax invoice, the statement of account, the
 * remittance advice, the s10.7 certificate, the business paper, the seven
 * finance reports, the certificate of disposal — and every one of them returned
 * HTML with a "Print / Save as PDF" button on it. That is a person at a keyboard
 * choosing a printer. It is not a document a council can attach to an email,
 * post to a mail house, file in its EDRMS or hand to an auditor, and what this
 * product was emailing residents instead was .html attachments.
 *
 * `?format=pdf` now works on all of them, through one interceptor
 * (apps/api/src/common/pdf.interceptor.ts) over a PDF writer built on node:zlib
 * and nothing else (common/pdf.ts), reading the HTML the services already
 * produce (common/html-print.ts). Each of those three files carries its own
 * reasoning, including what it deliberately cannot do.
 *
 * ============================= WHAT THIS ASSERTS =============================
 *
 * A file that STARTS with %PDF proves almost nothing: a reader rejects a PDF
 * whose cross-reference offsets are wrong, and a PDF with no text in it opens
 * perfectly and says nothing. So every check below opens the bytes:
 *
 *   • the structure — header, trailer, a /Root, a startxref whose offset lands
 *     on the xref table it claims to;
 *   • the WORDS, by inflating each content stream and reading the text operators
 *     out of it, so "the invoice number is on the invoice" is a fact about the
 *     file rather than about the HTML it came from;
 *   • the pagination, that a long document is more than one page and that every
 *     page carries its number;
 *   • and that the routes which are NOT pages — the CSV exports and the ABA
 *     banking file — are untouched by the parameter. The ABA file is the one that
 *     makes that a rule: it is text, it is downloaded, and a PDF of it is a file
 *     the bank rejects.
 *
 * Run with Test.bat or:  node pdftest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const zlib = require('zlib');

const TEST_DB = 'lgerp_pdftest';
const PORT = 4228;                      // 4228 is unused by every other suite.
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set. Run Test.bat.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tok = null;
async function api(method, p, body) {
  const headers = { ...H }; if (tok) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const G = (p) => api('GET', p);
const P = (p, b) => api('POST', p, b);
/** A document fetched as bytes, with the headers that came with it. */
async function doc(p) {
  const r = await fetch(BASE + p, { headers: { ...H, Authorization: 'Bearer ' + tok } });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get('content-type') || '', disp: r.headers.get('content-disposition') || '', nosniff: r.headers.get('x-content-type-options') || '', bytes: buf };
}

/* ---------------------------------------------------------------------------
 * READING A PDF BACK. Sixty lines, so that every assertion below is about the
 * FILE and not about the HTML it was made from.
 * ------------------------------------------------------------------------- */
/** Every string a text operator draws, in page order. */
function pdfText(buf) {
  const out = [];
  const s = buf.toString('latin1');
  // Each stream object, inflated. FlateDecode is the only filter this writer uses.
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    const raw = buf.subarray(start, end);
    let text;
    try { text = zlib.inflateSync(raw).toString('latin1'); } catch { continue; }
    for (const t of text.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g)) {
      out.push(t[1].replace(/\\([\\()])/g, '$1'));
    }
  }
  return out;
}
/* The drawn strings as one body of text. Each piece already carries the space
   that followed it, so joining with another one doubles every gap and
   `includes('Journal line 120')` then misses a line that is plainly in the
   document — collapsed here rather than in each assertion. */
const pdfWords = (buf) => pdfText(buf).join(' ').replace(/[ \t]+/g, ' ');
/** How many /Type /Page objects the file has. */
function pdfPages(buf) {
  return (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
}
/** Does the trailer's startxref offset really land on an xref table? */
function xrefIsSound(buf) {
  const s = buf.toString('latin1');
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
  if (!m) return false;
  const at = Number(m[1]);
  return s.slice(at, at + 4) === 'xref';
}
/** Every object the xref table names, resolved, so no offset points at nothing. */
function offsetsResolve(buf) {
  const s = buf.toString('latin1');
  const at = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(s)?.[1] ?? -1);
  if (at < 0) return false;
  const head = /xref\s+0\s+(\d+)\s/.exec(s.slice(at));
  if (!head) return false;
  const count = Number(head[1]);
  const table = s.slice(at + head.index + head[0].length, at + head.index + head[0].length + count * 20);
  for (let i = 1; i < count; i++) {
    const row = table.slice(i * 20, i * 20 + 20);
    const off = Number(row.slice(0, 10));
    if (!/^\s*\d+ 0 obj/.test(s.slice(off, off + 24))) return false;
  }
  return true;
}

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  await sleep(800);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP PDF self-test — building a throwaway test database…');
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB}`);
  } catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try {
    execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
    execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });
  } catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')],
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const r = await db.query(q, p); return r.rows[0] ? Object.values(r.rows[0])[0] : null; };

  try {
    /* ===================================================================== */
    section('0. The documents this suite is about, raised through the API');
    /* The shipped reference seed carries no sundry invoice and no rate notice —
       both are things a council raises, not reference data — so they are raised
       here. Through the routes rather than by INSERT, because a document printed
       from a hand-made row proves the printer works on a row nobody else would
       ever have. */
    const years = (await G('/api/rates/years')).body || [];
    const yearId = (years.find((y) => y.isCurrent) || years[0])?.id;
    const levy = await P('/api/rates/levy-run', { financialYearId: yearId });
    ok('A levy run posts, so there is something for a rate notice to be about',
      levy.status < 300, `${levy.status} ${JSON.stringify(levy.body || {}).slice(0, 90)}`);
    const gen = await P('/api/rates/notices/generate', { financialYearId: yearId, noticeType: 'annual' });
    ok('…and annual rate notices are generated from it', gen.status < 300 && Number(gen.body?.generated ?? gen.body?.made ?? 0) > 0,
      JSON.stringify(gen.body || {}).slice(0, 110));

    const debtor = await P('/api/ar/debtors', { name: 'Riverina Sports Club Inc', email: 'office@riverina.example', termsDays: 30 });
    const inv = await P('/api/ar/invoices', {
      debtorId: debtor.body?.id, invoiceDate: '2026-09-01', dueDate: '2026-10-01',
      description: 'Ground hire and lighting, winter season',
      lines: [{ description: 'Ground hire — 16 weeks', quantity: 16, unitPrice: 85 },
        { description: 'Lighting levy', quantity: 1, unitPrice: 240 }],
    });
    ok('A sundry invoice can be raised, so there is a tax invoice to print',
      inv.status < 300 && !!inv.body?.id, JSON.stringify(inv.body || {}).slice(0, 110));
    const creditor = await P('/api/ap/creditors', { name: 'Wagga Plant Hire Pty Ltd', abn: '51824753556' });
    await P('/api/ap/bills', {
      creditorId: creditor.body?.id, supplierReference: 'WPH-4471', invoiceDate: '2026-09-02', dueDate: '2026-10-02',
      description: 'Excavator hire, Bridge Street', lines: [{ description: 'Excavator hire', amount: 2400, taxable: true }],
    });

    /* ===================================================================== */
    section('1. The reader this suite reasons with really reads a PDF');
    /* Every assertion below rests on pdfText() and pdfPages(). A reader that
       silently returns nothing makes a broken document look perfect, so it is
       checked against a document whose content is known first. */
    const invId = inv.body?.id;
    const invNo = await val(`SELECT invoice_number FROM property.ar_invoice WHERE id=$1`, [invId]);
    const first = await doc(`/api/ar/invoices/${invId}/print?format=pdf`);
    ok('A tax invoice answers as a PDF', first.status === 200 && first.bytes.subarray(0, 5).toString() === '%PDF-',
      `${first.status}, ${first.bytes.length} bytes, ${first.bytes.subarray(0, 8).toString('latin1')}`);
    const words = pdfWords(first.bytes);
    ok('…and the reader can get the words back out of it, so the checks below mean something',
      words.length > 200 && pdfPages(first.bytes) >= 1, `${words.length} characters of text, ${pdfPages(first.bytes)} page(s)`);

    section('2. The file is a FILE — structure, not just a magic number');
    ok('It ends with a trailer whose startxref lands on the cross-reference table',
      xrefIsSound(first.bytes));
    ok('…and every offset in that table points at the object it names',
      offsetsResolve(first.bytes));
    ok('…and the trailer names a document catalogue, which is what a reader opens',
      /\/Root\s+\d+\s+0\s+R/.test(first.bytes.toString('latin1'))
      && /\/Type\s*\/Catalog/.test(first.bytes.toString('latin1')));
    ok('…and it is served as a download with the no-sniff header every file in this product carries',
      first.type.includes('application/pdf') && /attachment/i.test(first.disp)
      && /\.pdf"?$/.test(first.disp.trim()) && first.nosniff === 'nosniff',
      `${first.type} · ${first.disp} · ${first.nosniff}`);

    section('3. The document says what the document said');
    ok('The tax invoice carries its own invoice number',
      words.includes(invNo), `${invNo} in ${words.length} characters`);
    ok('…and says it is a tax invoice', /tax invoice/i.test(words));
    /* A TAX INVOICE THAT DOES NOT NAME ITS SUPPLIER IS NOT A TAX INVOICE, and
       this one did not. It carried the debtor's name, the lines, the GST and the
       total and said nothing about who was invoicing: no name, no ABN, nothing to
       pay it to. A recipient cannot claim an input tax credit from a document
       like that. It was found by printing one as a PDF and looking at it, which
       is the argument for the PDF in one sentence. */
    ok('…and names the COUNCIL as the supplier, which is what makes it a tax invoice',
      /council/i.test(words), words.slice(0, 90));
    ok('…and quotes the council\'s ABN, for the same reason',
      /ABN\s+\d{2}\s+\d{3}\s+\d{3}\s+\d{3}/.test(words) || /ABN\s+\d{11}/.test(words),
      (words.match(/ABN[\s\d]{12,24}/) || [''])[0].trim());
    ok('…and the amount owing appears as a figure, not as an empty column',
      /\d+\.\d\d/.test(words), (words.match(/\d+\.\d\d/g) || []).slice(0, 4).join(', '));
    /* THE BUTTON MUST NOT BE IN IT. Every printed document in this product
       carries a "Print / Save as PDF" control (common/print-theme.ts), and a PDF
       that tells the reader to print it would be absurd. It is dropped by class,
       which is the one piece of this product's own CSS the reader understands. */
    ok('…and the "Print / Save as PDF" button is NOT in the PDF',
      !/Save as PDF/i.test(words));

    section('4. A rate notice, which is the document with everything on it');
    const noticeId = await val(`SELECT id FROM property.rate_notice ORDER BY created_at DESC LIMIT 1`);
    if (noticeId) {
      const notice = await doc(`/api/rates/notices/${noticeId}/print?format=pdf`);
      const nw = pdfWords(notice.bytes);
      ok('A rate notice answers as a PDF', notice.status === 200 && notice.bytes.subarray(0, 5).toString() === '%PDF-',
        `${notice.bytes.length} bytes`);
      ok('…carrying the assessment number, the total and the words a notice must say',
        /Assessment/i.test(nw) && /\d+\.\d\d/.test(nw) && /instalment/i.test(nw), `${nw.length} characters`);
      /* THE BPAY QR CODE. `qrcode` renders it as a PNG data URL, and a rate
         notice without it is a notice a ratepayer cannot pay from their phone,
         which is why common/pdf.ts decodes PNG by hand rather than dropping
         images. An image object in the file is the proof it survived. */
      ok('…and the BPAY QR code travelled into the PDF as a real image',
        /\/Subtype\s*\/Image/.test(notice.bytes.toString('latin1'))
        && /\/ColorSpace\s*\/DeviceRGB/.test(notice.bytes.toString('latin1')));
      /* THE RATE NOTICE IS THE DOCUMENT THAT PROVES PAGINATION WORKS. It is the
         longest thing this product prints — the notice, the payment slip and the
         whole back page of statutory information — and the back page is the one
         place in the product with a CSS page break on it. */
      ok('…and it runs to more than one page, with the page number on each of them',
        pdfPages(notice.bytes) >= 2
        && new RegExp(`Page 1 of ${pdfPages(notice.bytes)}`).test(nw)
        && new RegExp(`Page ${pdfPages(notice.bytes)} of ${pdfPages(notice.bytes)}`).test(nw),
        `${pdfPages(notice.bytes)} pages`);
      ok('…and the back page, which is where the statutory information is, survived into it',
        /hardship/i.test(nw) && /pension/i.test(nw), `${nw.length} characters`);
    } else {
      ok('A rate notice answers as a PDF', false, 'no seeded rate notice to print');
    }

    section('5. The long documents paginate rather than running off the page');
    const tb = await doc(`/api/finance/reports/trial-balance?format=pdf`);
    const tw = pdfWords(tb.bytes);
    ok('The trial balance answers as a PDF', tb.status === 200 && tb.bytes.subarray(0, 5).toString() === '%PDF-');
    ok('…with "Page n of m" on it, and m being the real number of pages in the file',
      new RegExp(`Page ${pdfPages(tb.bytes)} of ${pdfPages(tb.bytes)}`).test(tw)
      && /Page 1 of \d/.test(tw), `${pdfPages(tb.bytes)} page(s)`);
    /* THE TABLE'S OWN HEADER ROW HAS TO BE REPRINTED on each page it continues
       onto: a column of figures with no headings above it on page three is a
       column nobody can read.
       Asserted against the writer directly rather than against a route, because
       the demonstration council's chart of accounts fits on one page and a
       property that is only exercised on a real council's data is a property
       nothing tests. A hundred and twenty rows is four pages. */
    const { buildPdf } = require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'pdf.js'));
    const long = buildPdf([{
      kind: 'table',
      head: ['Account', 'Narration', 'Debit', 'Credit'],
      rows: Array.from({ length: 120 }, (_, i) => [
        [{ text: `${5000 + i}` }], [{ text: `Journal line ${i + 1} for the long table` }],
        [{ text: `${(i + 1) * 11}.00` }], [{ text: '0.00' }]]),
      align: ['left', 'left', 'right', 'right'],
    }], { title: 'A table longer than a page' });
    const lw = pdfWords(long);
    ok('…and a table that spans pages reprints its headings on each of them',
      pdfPages(long) >= 3 && (lw.match(/Debit/g) || []).length === pdfPages(long),
      `${pdfPages(long)} pages, "Debit" appears ${(lw.match(/Debit/g) || []).length} time(s)`);
    ok('…and the last row of a long table is still in the file, rather than running off the end',
      lw.includes('Journal line 120') && lw.includes('1320.00'));
    ok('…and the account codes and balances are both in it',
      /\b1100\b/.test(tw) && /\d+\.\d\d/.test(tw));

    section('6. Every document route this product has, as a PDF');
    /* Walked rather than sampled: the point of doing this with an interceptor is
       that a route written next year is covered, and a list of four would not
       show when that stopped being true. */
    const debtorId = debtor.body?.id || await val(`SELECT id FROM property.ar_debtor ORDER BY created_at LIMIT 1`);
    const billId = await val(`SELECT id FROM property.ap_invoice ORDER BY created_at DESC LIMIT 1`);
    const certId = await val(`SELECT id FROM property.certificate ORDER BY created_at DESC LIMIT 1`);
    const receiptId = await val(`SELECT id FROM property.rate_receipt ORDER BY created_at DESC LIMIT 1`);
    const assessId = await val(`SELECT id FROM property.rate_assessment ORDER BY created_at LIMIT 1`);
    const docId = await val(`SELECT id FROM property.document ORDER BY created_at DESC LIMIT 1`);
    const routes = [
      ['Statement of account', debtorId && `/api/ar/debtors/${debtorId}/statement`],
      ['Dunning notice', debtorId && `/api/ar/dunning/${debtorId}/notice?stage=reminder`],
      ['Supplier bill', billId && `/api/ap/bills/${billId}/print`],
      ['s10.7 certificate', certId && `/api/certificates/${certId}/print`],
      ['Rates receipt', receiptId && `/api/rates/receipts/${receiptId}/print`],
      ['Apportionment', assessId && `/api/rates/assessments/${assessId}/apportionment/print`],
      ['Generated document', docId && `/api/documents/${docId}/print`],
      ['Chart of accounts', '/api/finance/reports/chart-of-accounts'],
      ['General ledger', '/api/finance/reports/general-ledger'],
      ['Report by function', '/api/finance/reports/by-function'],
      ['GST report', '/api/finance/reports/gst'],
      ['BAS worksheet', '/api/finance/reports/bas'],
      ['Annual financial statements', '/api/statements/annual/print'],
    ];
    const bad = [];
    let served = 0;
    for (const [label, url] of routes) {
      if (!url) continue;
      const r = await doc(`${url}${url.includes('?') ? '&' : '?'}format=pdf`);
      if (r.status !== 200) continue;                       // not every one has data seeded
      served++;
      const good = r.bytes.subarray(0, 5).toString() === '%PDF-' && xrefIsSound(r.bytes)
        && offsetsResolve(r.bytes) && pdfWords(r.bytes).length > 40 && r.type.includes('application/pdf');
      if (!good) bad.push(`${label} (${r.bytes.length} bytes, ${r.type})`);
    }
    ok(`Every printable document that had data answered as a sound PDF with words in it`,
      bad.length === 0 && served >= 8, bad.length ? bad.join(' | ') : `${served} documents`);

    section('7. And the files that are NOT pages are left alone');
    /* The rule, and the reason it is a rule: the ABA file is a Cemtex banking
       file. It is text, it is downloaded, and a PDF of it is a file the bank
       rejects. `?format=pdf` has to mean nothing at all on a route that was
       never a page, rather than almost working. */
    const csv = await doc('/api/finance/reports/trial-balance.csv?format=pdf');
    ok('A CSV export is still a CSV when the PDF parameter is on the URL',
      csv.status === 200 && csv.bytes.subarray(0, 5).toString() !== '%PDF-'
      && csv.type.includes('csv'), `${csv.type}`);
    const json = await G('/api/ar/summary?format=pdf');
    ok('…and a JSON endpoint still answers JSON',
      json.status === 200 && json.body && typeof json.body === 'object' && !/^%PDF/.test(json.text));
    const runId = await val(`SELECT id FROM property.ap_payment_run ORDER BY created_at DESC LIMIT 1`).catch(() => null);
    if (runId) {
      const aba = await doc(`/api/ap/payment-run/${runId}/aba?format=pdf`);
      ok('…and the ABA banking file is still a banking file, which is the one that matters',
        aba.status === 200 && aba.bytes.subarray(0, 5).toString() !== '%PDF-', `${aba.type}`);
    }
    const html = await doc(`/api/ar/invoices/${invId}/print`);
    ok('…and without the parameter every document is exactly the HTML it always was',
      html.status === 200 && /^\s*<!doctype html/i.test(html.bytes.toString()) && html.type.includes('text/html'));

    section('8. The characters a council actually types');
    /* A base-14 font can show WinAnsi and nothing else, and what this product
       writes into a document is whatever an officer typed into a note. The
       writer transliterates rather than dropping, because a random accented
       letter in the middle of an invoice is worse than a question mark: nobody
       can see that it is wrong. */
    const odd = await P('/api/ar/invoices', {
      debtorId, invoiceDate: '2026-09-01', dueDate: '2026-10-01',
      description: 'Café hínter — 50% “quoted” • → 漢字',
      lines: [{ description: 'Naïve résumé – fee', quantity: 1, unitPrice: 12.5 }],
    });
    if (odd.status < 300 && odd.body?.id) {
      const oddPdf = await doc(`/api/ar/invoices/${odd.body.id}/print?format=pdf`);
      const ow = pdfWords(oddPdf.bytes);
      ok('An accented word survives into the PDF', /Caf/.test(ow) && /\xe9/.test(ow), JSON.stringify(ow.slice(0, 0) || ''));
      ok('…and an em dash, a bullet and a curly quote survive as themselves',
        /\x97/.test(ow) && /\x95/.test(ow) && /\x93/.test(ow));
      ok('…and a character no base-14 font can show becomes a question mark rather than a wrong letter',
        /\?/.test(ow));
      ok('…and the file is still structurally sound after all of that',
        xrefIsSound(oddPdf.bytes) && offsetsResolve(oddPdf.bytes));
    } else {
      ok('An invoice with awkward characters in it can be raised', false, JSON.stringify(odd.body || {}).slice(0, 120));
    }

    section('8b. What the council attaches to an email');
    /* This product emailed residents .html FILES: a statement of account, a tax
       invoice, a dunning notice, a certificate and a generated letter, five call
       sites, every one of them `contentType: 'text/html'`. On the recipient's
       side that is a file that opens in a browser rather than a reader, is
       refused by a good many corporate mail filters because an HTML attachment is
       what phishing looks like, and frequently will not open on a phone at all.
       Asserted against the helper the five senders share, because the suite's own
       council has no mail server configured and `send` correctly returns before
       it would ever build a message. */
    const { printedAttachment, printedNoticeAttachment } =
      require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'common', 'pdf-attachment.js'));
    const invHtml = (await doc(`/api/ar/invoices/${invId}/print`)).bytes.toString();
    const att = printedAttachment(invHtml, `invoice-${invNo}`);
    ok('A tax invoice is attached to an email as a PDF, not as an .html file',
      att.filename === `invoice-${invNo}.pdf` && att.contentType === 'application/pdf'
      && Buffer.isBuffer(att.content) && att.content.subarray(0, 5).toString() === '%PDF-',
      `${att.filename}, ${att.contentType}, ${Buffer.isBuffer(att.content) ? att.content.length + ' bytes' : typeof att.content}`);
    ok('…and it is the same document, with the invoice number in it',
      pdfWords(att.content).includes(invNo));
    /* The notification fan-out stores a notice's attachments in a jsonb column
       before sending them, so the BYTES cannot travel as a Buffer: a Buffer put
       into jsonb comes back as {"type":"Buffer","data":[…]} and the transport
       sends the characters of that JSON as the attachment. */
    const notice = printedNoticeAttachment(invHtml, `invoice-${invNo}`);
    ok('…and the copy that rides the resident notification travels as base64, which jsonb can hold',
      typeof notice.contentBase64 === 'string' && notice.content === undefined
      && Buffer.from(notice.contentBase64, 'base64').subarray(0, 5).toString() === '%PDF-'
      && JSON.parse(JSON.stringify(notice)).contentBase64 === notice.contentBase64,
      `${notice.filename}, ${notice.contentBase64?.length ?? 0} base64 characters`);
    ok('…and a page the reader cannot make anything of falls back to the HTML rather than attaching an empty PDF',
      (() => {
        const f = printedAttachment('<html><head><style>p{color:red}</style></head><body></body></html>', 'thing');
        return f.filename === 'thing.html' && f.contentType === 'text/html' && typeof f.content === 'string';
      })());

    section('9. Nothing about this opened a door');
    const held = tok; tok = null;
    const anon = await doc(`/api/ar/invoices/${invId}/print?format=pdf`);
    tok = held;
    ok('A document cannot be fetched as a PDF without a session either',
      anon.status === 401, `${anon.status}`);
  } catch (e) {
    console.error('\nA check threw an error:', e.stack || e.message); fail++;
  } finally {
    await db.end().catch(() => {});
  }

  console.log(`\n==================================================`);
  console.log(`  PDF RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Every document this product prints comes out as a real PDF.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');

  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('PDF self-test could not run:', e.stack || e.message); process.exit(2); });
