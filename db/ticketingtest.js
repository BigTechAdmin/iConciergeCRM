/* =============================================================================
 * LGERP ticketing: self-test (BR-T0 to BR-T9).
 *
 * Ticket types and capacity, early-bird prices, the box office by every
 * channel, held orders that lapse, allocated seats nobody can be sold twice,
 * QR check-in (scan, paper and the attendee list), thermal printing, Apple and
 * Google Wallet passes, refunds and credits under a policy, season passes and
 * bundles, the resident app (scoped to the resident), another ticketing
 * platform's events and sales, and the money reaching receivables.
 *
 * Run:  node ticketingtest.js   (needs DATABASE_URL)
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TEST_DB = 'lgerp_ticketingtest';
const PORT = 4312;
const SIM_PORT = 4393;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;
async function api(method, p, body, tok, raw) {
  const h = { ...H }; if (tok) h.Authorization = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); if (raw) return { status: r.status, text: t };
  let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j };
}
const msgOf = (r) => String(r?.body?.message || JSON.stringify(r?.body || '')).slice(0, 300);

/* ---- A stand-in for another ticketing platform (BR-T0) ------------------- */
const platform = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer hx-key-123') { res.writeHead(401); res.end('{}'); return; }
  res.writeHead(200, { 'content-type': 'application/json' });
  if (req.url === '/v1/events') return res.end(JSON.stringify({ data: [{ _id: 'hx-ev-1', title: 'Riverside Jazz', date: '2026-12-05T09:00:00Z', location: { name: 'Riverside Park' } }] }));
  if (req.url === '/v1/orders') return res.end(JSON.stringify({ data: [{ _id: 'hx-o-1', eventId: 'hx-ev-1', buyer: { name: 'Pat Platform', email: 'ticketbuyer@example.com' }, qty: 3, totals: { gross: 84 }, createdAt: '2026-11-01T01:00:00Z' }, { _id: 'hx-o-2', eventId: 'hx-ev-1', buyer: { name: 'Nobody Known', email: 'nobody@example.org' }, qty: 1, totals: { gross: 28 }, createdAt: '2026-11-01T02:00:00Z' }] }));
  res.end('{"data":[]}');
});

let apiProc = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { platform.close(); } catch {}
  await sleep(600);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}
function derItems(buf, start = 0, end = buf.length) { const out = []; let i = start; while (i < end) { const tag = buf[i]; let len = buf[i + 1]; let hdr = 2; if (len & 0x80) { const n = len & 0x7f; len = 0; for (let k = 0; k < n; k++) len = len * 256 + buf[i + 2 + k]; hdr = 2 + n; } out.push({ tag, start: i, hdr, len }); i += hdr + len; } return out; }
const inner = (b, x) => derItems(b, x.start + x.hdr, x.start + x.hdr + x.len);
function unzipStored(buf) { const files = {}; let i = 0; while (buf.readUInt32LE(i) === 0x04034b50) { const n = buf.readUInt16LE(i + 26), e = buf.readUInt16LE(i + 28), size = buf.readUInt32LE(i + 18); const name = buf.subarray(i + 30, i + 30 + n).toString(); const start = i + 30 + n + e; files[name] = buf.subarray(start, start + size); i = start + size; } return files; }

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP ticketing self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }
  await new Promise((r) => platform.listen(SIM_PORT, '127.0.0.1', r));
  const keyring = path.join(require('os').tmpdir(), `lgerp-ticketing-keyring-${process.pid}.json`);
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true', LGERP_SECRET_KEY_FILE: keyring }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }
  const login = async (u, p) => (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: u, password: p }) })).json())?.token;
  const g = await login('gloria', 'lgerp');
  const tdb = quietPool({ connectionString: testUrl.toString() });
  const val = async (q, p = []) => { const x = (await tdb.query(q, p)).rows[0]; return x ? Object.values(x)[0] : null; };
  const inDays = (d, h = 19) => { const t = new Date(Date.now() + d * 86400000); t.setUTCHours(h - 11, 0, 0, 0); return t.toISOString(); };
  const qrOf = async (ticketId) => { const t = (await tdb.query(`SELECT ticket_number, qr_token FROM property.ticket WHERE id=$1`, [ticketId])).rows[0]; return `LGTK1:${t.ticket_number}:${t.qr_token}`; };
  try {
    section('1. Off by default, the refund policy, and switching it on');
    let r = await api('GET', '/api/ticketing/settings', null, g);
    ok('Ticketing ships switched off', r.status === 200 && r.body.enabled === false, msgOf(r));
    const pol = (await api('GET', '/api/ticketing/policies', null, g)).body || [];
    ok('A default refund policy is there, marked as a proposal for the council to set', pol.some((p) => p.isDefault && /proposal/.test(p.name) && p.rules.length === 3));
    r = await api('POST', '/api/ticketing/settings', { enabled: true, holdMinutes: 10 }, g);
    ok('Ticketing is switched on', r.status === 200 && r.body.enabled === true);

    section('2. Ticket types, capacity and early-bird prices (BR-T1, BR-T8)');
    r = await api('POST', '/api/ticketing/events', { title: 'Summer Concert', venueName: 'Town Hall', startsAt: inDays(30), capacity: 40,
      types: [{ name: 'Adult', price: 30, windows: [{ label: 'Early bird', price: 24, startsAt: inDays(-1), endsAt: inDays(5), quantityLimit: 2 }] }, { name: 'Concession', price: 20, needsConcession: true }, { name: 'Child', price: 10, capacity: 2 }, { name: 'Family of four', price: 70, admits: 4 }] }, g);
    const ev = r.body; const T = Object.fromEntries((ev?.types || []).map((t) => [t.name, t]));
    ok('An event is made with adult, concession, child and group tickets, each with its price and capacity', r.status === 200 && ev.types.length === 4 && T['Family of four'].admits === 4 && T.Child.capacity === 2 && T.Concession.needsConcession, msgOf(r));
    ok('The adult price now is the early-bird price', near(T.Adult.priceNow, 24) && T.Adult.priceLabel === 'Early bird');
    r = await api('POST', '/api/ticketing/events', { ...ev, types: [{ id: T.Adult.id, name: 'Adult', price: 30, windows: [{ label: 'Too good', price: 40, startsAt: inDays(-1), endsAt: inDays(5) }] }] }, g);
    ok('An early-bird price above the full price is refused', r.status === 400 && /discount/.test(msgOf(r)));
    r = await api('POST', '/api/ticketing/orders', { eventId: ev.id, items: [{ ticketTypeId: T.Adult.id, quantity: 1 }] }, g);
    ok('Nothing is sold before the event is put on sale', r.status === 400 && /not on sale/.test(msgOf(r)));
    r = await api('POST', `/api/ticketing/events/${ev.id}/status`, { status: 'on_sale' }, g);
    ok('The event goes on sale', r.status === 200 && r.body.status === 'on_sale');

    section('3. The box office (BR-T2): a counter sale paid in cash, through receivables');
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', eventId: ev.id, buyerName: 'Walk In', items: [{ ticketTypeId: T.Adult.id, quantity: 3 }] }, g);
    const o1 = r.body;
    ok('Three adult tickets: the first two at the early-bird $24 (its limit is two), the third at $30', r.status === 200 && near(o1.total, 78) && o1.status === 'held' && o1.tickets.map((t) => t.price).sort().join() === '24,24,30', msgOf(r));
    ok('…held, not yet sold, with no QR code until it is paid', o1.tickets.every((t) => t.status === 'held' && !t.qr));
    r = await api('POST', `/api/ticketing/orders/${o1.id}/pay`, { method: 'cash' }, g);
    ok('Paid in cash: the order is paid and each ticket has its own QR code', r.status === 200 && r.body.status === 'paid' && r.body.tickets.every((t) => t.status === 'valid' && /^data:image\/png/.test(t.qr || '')), msgOf(r));
    const inv1 = await val(`SELECT invoice_id FROM property.ticket_order WHERE id=$1`, [o1.id]);
    ok('…a receivables invoice for $78.00, GST included, now fully paid', near(await val(`SELECT total FROM property.ar_invoice WHERE id=$1`, [inv1]), 78) && near(await val(`SELECT balance FROM property.ar_invoice WHERE id=$1`, [inv1]), 0) && near(await val(`SELECT gst FROM property.ar_invoice WHERE id=$1`, [inv1]), 7.09));
    ok('…and the cash is in the payments register against the order', near(await val(`SELECT amount FROM property.payment_transaction WHERE source_record_id=$1 AND module_code='ticketing'`, [o1.id]), 78) && await val(`SELECT method FROM property.payment_transaction WHERE source_record_id=$1`, [o1.id]) === 'cash');
    r = await api('POST', `/api/ticketing/orders/${o1.id}/pay`, { method: 'cash' }, g);
    ok('An order is paid only once', r.status === 400 && /already paid/.test(msgOf(r)));
    r = await api('POST', '/api/ticketing/orders', { channel: 'phone', eventId: ev.id, buyerName: 'On the phone', items: [{ ticketTypeId: T.Child.id, quantity: 3 }] }, g);
    ok('A type\'s capacity is kept: three child tickets when two exist is refused', r.status === 400 && /Only 2 Child/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ticketing/orders', { channel: 'door', eventId: ev.id, items: [{ ticketTypeId: T['Family of four'].id, quantity: 10 }] }, g);
    ok('The event\'s capacity counts the people a group ticket admits: ten family tickets (40 people) on top of 3 sold is refused', r.status === 400 && /place\(s\) are left/.test(msgOf(r)), msgOf(r));
    r = await api('POST', '/api/ticketing/orders', { channel: 'phone', eventId: ev.id, buyerName: 'Expiring', items: [{ ticketTypeId: T.Child.id, quantity: 2 }] }, g);
    const oExp = r.body;
    await tdb.query(`UPDATE property.ticket_order SET hold_expires_at=now() - interval '1 minute' WHERE id=$1`, [oExp.id]);
    r = await api('POST', `/api/ticketing/orders/${oExp.id}/pay`, { method: 'cash' }, g);
    ok('A hold not paid in time lapses: it cannot be paid, and its places go back on sale', r.status === 400 && /ran out/.test(msgOf(r)) && await val(`SELECT status FROM property.ticket_order WHERE id=$1`, [oExp.id]) === 'expired'
      && (await api('GET', `/api/ticketing/events/${ev.id}`, null, g)).body.types.find((t) => t.name === 'Child').remaining === 2, msgOf(r));

    section('4. Allocated seating (BR-T6)');
    r = await api('POST', '/api/ticketing/seat-maps', { name: 'Hall, two rows', rows: [{ section: 'Stalls', row: 'A', seats: 5, accessible: [1] }, { section: 'Stalls', row: 'B', seats: 5, companion: [1] }] }, g);
    const mapId = r.body?.id;
    ok('A seat map is made from its rows, with accessible and companion seats', r.status === 200 && r.body.seats === 10 && (await api('GET', `/api/ticketing/seat-maps/${mapId}`, null, g)).body.seats.some((s) => s.row === 'A' && s.number === 1 && s.kind === 'accessible'));
    r = await api('POST', '/api/ticketing/events', { title: 'Seated Play', venueName: 'Town Hall', seatMapId: mapId, startsAt: inDays(20), types: [{ name: 'Adult', price: 40 }] }, g);
    const sev = r.body; const sAdult = sev.types[0].id; const seat = (row, n) => sev.seats.find((s) => s.row === row && s.number === n).id;
    await api('POST', `/api/ticketing/events/${sev.id}/status`, { status: 'on_sale' }, g);
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', eventId: sev.id, items: [{ ticketTypeId: sAdult, quantity: 2 }] }, g);
    ok('At a seated event the seats have to be chosen', r.status === 400 && /choose the seats/.test(msgOf(r)));
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', eventId: sev.id, buyerName: 'Seat buyer', items: [{ ticketTypeId: sAdult, seatIds: [seat('A', 2), seat('A', 3)] }] }, g);
    const so = r.body;
    ok('Two seats are held for the order, each ticket naming its seat', r.status === 200 && so.tickets.length === 2 && so.tickets.every((t) => /Stalls, row A, seat [23]/.test(t.seat)), msgOf(r));
    r = await api('POST', '/api/ticketing/orders', { channel: 'phone', eventId: sev.id, items: [{ ticketTypeId: sAdult, seatIds: [seat('A', 3)] }] }, g);
    ok('A seat held for one order cannot be sold to another', r.status === 400 && /just been taken/.test(msgOf(r)));
    await api('POST', `/api/ticketing/orders/${so.id}/pay`, { method: 'eftpos', reference: 'EFTPOS 1234' }, g);
    const sevNow = (await api('GET', `/api/ticketing/events/${sev.id}`, null, g)).body;
    ok('Paid: the seats are sold on the seat map', sevNow.seats.filter((s) => s.status === 'sold').length === 2);

    section('5. Check-in (BR-T3): QR on a phone or paper, and the attendee list');
    const tk1 = o1.tickets[0].id, tk2 = o1.tickets[1].id;
    r = await api('POST', '/api/ticketing/check-in', { eventId: ev.id, code: await qrOf(tk1), method: 'scan' }, g);
    ok('A scanned QR code checks the ticket in, saying who and what it admits', r.status === 200 && r.body.ok === true && r.body.type === 'Adult' && r.body.admits === 1, msgOf(r));
    r = await api('POST', '/api/ticketing/check-in', { eventId: ev.id, code: await qrOf(tk1), method: 'scan' }, g);
    ok('The same ticket scanned twice is refused, with when it was first used', r.body?.ok === false && r.body.duplicate === true && /Already checked in/.test(r.body.reason));
    r = await api('POST', '/api/ticketing/check-in', { eventId: sev.id, code: await qrOf(tk2), method: 'paper' }, g);
    ok('A ticket for another event is refused at this door', r.body?.ok === false && /not this event/.test(r.body.reason));
    const forged = (await qrOf(tk2)).replace(/:[^:]+$/, ':' + crypto.randomBytes(18).toString('base64url'));
    ok('A forged code (a real ticket number with a made-up secret) is refused', (await api('POST', '/api/ticketing/check-in', { eventId: ev.id, code: forged }, g)).body?.ok === false);
    r = await api('GET', `/api/ticketing/events/${ev.id}/attendees`, null, g);
    ok('The attendee list shows every valid ticket and who has arrived', r.status === 200 && r.body.length === 3 && r.body.filter((a) => a.status === 'checked_in').length === 1);
    r = await api('POST', '/api/ticketing/check-in', { ticketId: tk2, method: 'list', eventId: ev.id }, g);
    ok('…and a name can be checked in from the list', r.body?.ok === true && await val(`SELECT check_in_method FROM property.ticket WHERE id=$1`, [tk2]) === 'list');

    section('6. Thermal printing (BR-T5)');
    r = await api('POST', '/api/ticketing/print', { ticketIds: [o1.tickets[2].id], width: 80 }, g, true);
    ok('Tickets print as a page sized for an 80 mm thermal printer, through any printer\'s driver, with the QR code', r.status === 200 && /@page\{size:80mm auto/.test(r.text) && /<img alt="Ticket code TK/.test(r.text) && /Summer Concert/.test(r.text));
    r = await api('POST', '/api/ticketing/print', { ticketIds: [o1.tickets[2].id], width: 58 }, g, true);
    ok('…or 58 mm', /@page\{size:58mm auto/.test(r.text));
    r = await api('GET', `/api/ticketing/tickets/${o1.tickets[2].id}/escpos?width=80`, null, g);
    const esc = Buffer.from(r.body?.contentBase64 || '', 'base64');
    ok('…or as ESC/POS commands for a printer driven directly: initialise, a QR code, and a cut', esc[0] === 0x1b && esc[1] === 0x40 && esc.includes(Buffer.from([0x1d, 0x28, 0x6b])) && esc.includes(Buffer.from([0x1d, 0x56])));

    section('7. Apple Wallet and Google Wallet (BR-T7)');
    r = await api('GET', `/api/ticketing/tickets/${o1.tickets[2].id}/apple-wallet`, null, g);
    ok('Without the council\'s Apple certificate, a pass is refused with what is missing', r.status === 400 && /pass type certificate/.test(msgOf(r)));
    const walletPem = fs.readFileSync(path.join(__dirname, 'fixtures', 'wallet-test-pass.pem'), 'utf8');
    r = await api('POST', '/api/ticketing/settings', { applePassTypeId: 'pass.test.lgerp', appleTeamId: 'TEAMTEST01', appleCertificate: walletPem }, g);
    ok('The pass type certificate is loaded, sealed', r.status === 200 && r.body.appleReady === true && !(await val(`SELECT apple_certificate FROM property.ticketing_settings`)).includes('PRIVATE KEY'));
    r = await api('GET', `/api/ticketing/tickets/${o1.tickets[2].id}/apple-wallet`, null, g);
    const pk = unzipStored(Buffer.from(r.body?.contentBase64 || '', 'base64'));
    const manifest = pk['manifest.json'] ? JSON.parse(pk['manifest.json'].toString()) : {};
    const passJson = pk['pass.json'] ? JSON.parse(pk['pass.json'].toString()) : {};
    ok('A .pkpass is made: pass.json, an icon, the manifest and the signature', r.status === 200 && r.body.contentType === 'application/vnd.apple.pkpass' && ['pass.json', 'icon.png', 'manifest.json', 'signature'].every((n) => pk[n]));
    ok('…the pass carries the ticket\'s QR code and the event', passJson.barcodes?.[0]?.message === await qrOf(o1.tickets[2].id) && passJson.eventTicket.primaryFields[0].value === 'Summer Concert' && passJson.passTypeIdentifier === 'pass.test.lgerp');
    ok('…the manifest\'s hashes match the files', Object.entries(manifest).every(([n, h]) => crypto.createHash('sha1').update(pk[n]).digest('hex') === h));
    {
      const sig = pk.signature; const top = derItems(sig)[0]; const ex = inner(sig, top).find((x) => x.tag === 0xa0); const sd = inner(sig, ex)[0]; const parts = inner(sig, sd);
      const si = inner(sig, parts[parts.length - 1])[0]; const f = inner(sig, si); const attrs = f.find((x) => x.tag === 0xa0); const sigVal = f[f.length - 1];
      const attrsSet = Buffer.concat([Buffer.from([0x31]), sig.subarray(attrs.start + 1, attrs.start + attrs.hdr + attrs.len)]);
      const cert = new crypto.X509Certificate(walletPem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)[0]);
      const digest = crypto.createHash('sha256').update(pk['manifest.json']).digest();
      ok('…and the signature is a valid PKCS#7 signature over the manifest by the pass certificate', attrsSet.includes(digest) && crypto.verify('sha256', attrsSet, cert.publicKey, sig.subarray(sigVal.start + sigVal.hdr, sigVal.start + sigVal.hdr + sigVal.len)));
    }
    const gk = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = { type: 'service_account', client_email: 'wallet@test-only.iam.gserviceaccount.com', private_key: gk.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    r = await api('POST', '/api/ticketing/settings', { googleIssuerId: '3388000000012345678', googleServiceAccount: JSON.stringify(sa) }, g);
    ok('The Google Wallet issuer and service account are loaded, sealed', r.status === 200 && r.body.googleReady === true);
    r = await api('GET', `/api/ticketing/tickets/${o1.tickets[2].id}/google-wallet`, null, g);
    const jwt = String(r.body?.url || '').replace('https://pay.google.com/gp/v/save/', '').split('.');
    const jp = jwt[1] ? JSON.parse(Buffer.from(jwt[1], 'base64url').toString()) : {};
    ok('A "save to Google Wallet" link is a JWT signed by the service account, carrying the ticket\'s QR code', jwt.length === 3 && crypto.verify('sha256', Buffer.from(`${jwt[0]}.${jwt[1]}`), gk.publicKey, Buffer.from(jwt[2], 'base64url'))
      && jp.payload?.eventTicketObjects?.[0]?.barcode?.value === await qrOf(o1.tickets[2].id) && jp.typ === 'savetowallet', JSON.stringify(jp).slice(0, 200));

    section('8. Refunds and credits under the policy (BR-T4)');
    const custId = await val(`SELECT id FROM property.customer WHERE email IS NOT NULL ORDER BY created_at LIMIT 1`);
    await tdb.query(`UPDATE property.customer SET email='ticketbuyer@example.com' WHERE id=$1`, [custId]);
    r = await api('POST', '/api/ticketing/orders', { channel: 'phone', eventId: ev.id, customerId: custId, items: [{ ticketTypeId: T.Concession.id, quantity: 2 }] }, g);
    const o2 = r.body;
    await api('POST', `/api/ticketing/orders/${o2.id}/pay`, { method: 'card', cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34' }, g);
    ok('A phone sale on a customer\'s record, paid by card through the gateway', (await api('GET', `/api/ticketing/orders/${o2.id}`, null, g)).body.status === 'paid');
    r = await api('POST', '/api/ticketing/refund-quote', { ticketIds: [o2.tickets[0].id] }, g);
    ok('Thirty days out, the policy refunds 100 per cent', r.status === 200 && r.body.pct === 100 && near(r.body.refund, 20), msgOf(r));
    const payId = await val(`SELECT payment_transaction_id FROM property.ticket_order WHERE id=$1`, [o2.id]);
    r = await api('POST', '/api/ticketing/refunds', { ticketIds: [o2.tickets[0].id], mode: 'refund', reason: 'Cannot attend' }, g);
    ok('A refund goes back through the payment it was paid with', r.status === 200 && near(r.body.amount, 20) && near(await val(`SELECT refunded_amount FROM property.payment_transaction WHERE id=$1`, [payId]), 20), msgOf(r));
    ok('…the ticket is refunded and can no longer be used', await val(`SELECT status FROM property.ticket WHERE id=$1`, [o2.tickets[0].id]) === 'refunded' && (await api('POST', '/api/ticketing/check-in', { code: await qrOf(o2.tickets[0].id) }, g)).body?.ok === false);
    ok('…and the order says it is part refunded', await val(`SELECT status FROM property.ticket_order WHERE id=$1`, [o2.id]) === 'part_refunded');
    r = await api('POST', '/api/ticketing/refunds', { ticketIds: [o2.tickets[1].id], mode: 'credit' }, g);
    const credits = (await api('GET', `/api/ticketing/customers/${custId}`, null, g)).body?.credits || [];
    ok('The other ticket is turned into a credit on the customer\'s record instead', r.status === 200 && r.body.mode === 'credit' && credits.length === 1 && near(credits[0].remaining, 20), msgOf(r));
    r = await api('POST', '/api/ticketing/orders', { channel: 'phone', eventId: ev.id, customerId: custId, items: [{ ticketTypeId: T.Adult.id, quantity: 1 }] }, g);
    const o3 = r.body;
    r = await api('POST', `/api/ticketing/orders/${o3.id}/pay`, { method: 'cash', creditIds: [credits[0].id] }, g);
    ok('The credit pays towards the next order: a $30 ticket with $20 credit takes $10 in cash', r.status === 200 && near(r.body.creditUsed, 20) && near(await val(`SELECT amount FROM property.payment_transaction WHERE source_record_id=$1`, [o3.id]), 10), msgOf(r));
    ok('…the credit is used up, and receivables shows it as a credit note against the invoice', near(await val(`SELECT remaining FROM property.ticket_credit WHERE id=$1`, [credits[0].id]), 0) && near(await val(`SELECT balance FROM property.ar_invoice WHERE id=(SELECT invoice_id FROM property.ticket_order WHERE id=$1)`, [o3.id]), 0));
    await tdb.query(`UPDATE property.ticket_refund_policy SET admin_fee=2.50 WHERE is_default`);
    await tdb.query(`UPDATE property.ticket_event SET starts_at=now() + interval '5 days' WHERE id=$1`, [ev.id]);
    r = await api('POST', '/api/ticketing/refund-quote', { ticketIds: [o3.tickets[0].id] }, g);
    ok('Five days out the policy refunds 50 per cent, less its admin fee', r.body?.pct === 50 && near(r.body.refund, 30 * 0.5 - 2.5), JSON.stringify(r.body));
    r = await api('POST', '/api/ticketing/refunds', { ticketIds: [o3.tickets[0].id], mode: 'refund' }, g);
    ok('A refund on an order paid partly by credit gives back only the cash that was paid as money, and the rest of the $12.50 as a credit again', r.status === 200 && near(r.body.amount, 10) && near(r.body.creditReturned, 2.5), msgOf(r));

    section('9. Seasons and bundles (BR-T9)');
    r = await api('POST', '/api/ticketing/events', { title: 'Autumn Talk', startsAt: inDays(40), capacity: 100, types: [{ name: 'Adult', price: 15 }] }, g);
    const ev3 = r.body; await api('POST', `/api/ticketing/events/${ev3.id}/status`, { status: 'on_sale' }, g);
    r = await api('POST', '/api/ticketing/seasons', { name: 'Two-show bundle', kind: 'bundle', price: 35, eventIds: [ev.id, ev3.id] }, g);
    const bundle = r.body?.id;
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', seasonId: bundle, buyerName: 'Bundle buyer' }, g);
    ok('A bundle is sold as one order with a ticket for each of its events, the price shared', r.status === 200 && r.body.tickets.length === 2 && near(r.body.total, 35) && near(r.body.tickets.reduce((t, x) => t + x.price, 0), 35), msgOf(r));
    await api('POST', `/api/ticketing/orders/${r.body.id}/pay`, { method: 'cash' }, g);
    r = await api('POST', '/api/ticketing/seasons', { name: 'Autumn season', kind: 'season', price: 20, maxEvents: 1, startsOn: new Date().toISOString().slice(0, 10), endsOn: inDays(60).slice(0, 10) }, g);
    const season = r.body?.id;
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', seasonId: season }, g);
    ok('A season pass needs a customer, so the holder can use it event by event', r.status === 400);
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', seasonId: season, customerId: custId }, g);
    await api('POST', `/api/ticketing/orders/${r.body.id}/pay`, { method: 'cash' }, g);
    const passId = (await api('GET', `/api/ticketing/orders/${r.body.id}`, null, g)).body.passes[0].id;
    r = await api('POST', `/api/ticketing/passes/${passId}/redeem`, { eventId: ev3.id }, g);
    ok('The season pass is used for an event in the season, free', r.status === 200 && r.body.eventsLeft === 0 && near(await val(`SELECT price_paid FROM property.ticket WHERE id=$1`, [r.body.ticketId]), 0), msgOf(r));
    r = await api('POST', `/api/ticketing/passes/${passId}/redeem`, { eventId: ev.id }, g);
    ok('…and only for as many events as it covers', r.status === 400 && /all 1 events/.test(msgOf(r)), msgOf(r));

    section('10. The resident app, scoped to the resident');
    await tdb.query(`INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at) VALUES ($1,'ticketbuyer@example.com', crypt('secretT1', gen_salt('bf',10)), true, now())`, [custId]);
    const rt = (await api('POST', '/api/portal/login', { email: 'ticketbuyer@example.com', password: 'secretT1' })).body?.token;
    const other = (await api('POST', '/api/portal/register', { email: 'someoneelse@example.com', password: 'secretO1', firstName: 'Other', lastName: 'Resident' })).body?.token;
    r = await api('GET', '/api/portal/ticket-events', null, rt);
    ok('A resident sees the events on sale online', r.status === 200 && r.body.some((e) => e.id === ev3.id), msgOf(r));
    r = await api('GET', `/api/portal/ticket-events/${ev3.id}`, null, rt);
    ok('…with today\'s prices and what is left, and nothing about other buyers', r.status === 200 && r.body.types[0].priceNow === 15 && !JSON.stringify(r.body).match(/buyer|customer|holder/i));
    r = await api('POST', '/api/portal/ticket-orders', { eventId: ev3.id, items: [{ ticketTypeId: ev3.types[0].id, quantity: 2 }] }, rt);
    const ro = r.body;
    ok('The resident buys two tickets in the app, on their own record', r.status === 200 && ro.channel === 'app' && ro.customerId === custId && near(ro.total, 30), msgOf(r));
    ok('Another resident cannot see that order', (await api('GET', `/api/portal/ticket-orders/${ro.id}`, null, other)).status === 404);
    ok('…nor pay it, nor cancel it', (await api('POST', `/api/portal/ticket-orders/${ro.id}/pay`, { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34' }, other)).status === 404 && (await api('POST', `/api/portal/ticket-orders/${ro.id}/cancel`, null, other)).status === 404);
    r = await api('POST', `/api/portal/ticket-orders/${ro.id}/pay`, { cardNumber: '4242424242424242', cvn: '123', expiryMonth: '12', expiryYear: '34' }, rt);
    ok('The resident pays by card and gets the tickets with their QR codes', r.status === 200 && r.body.status === 'paid' && r.body.tickets.every((t) => /^data:image\/png/.test(t.qr || '')), msgOf(r));
    r = await api('GET', '/api/portal/ticket-orders', null, rt);
    ok('Their orders list holds their own orders only', r.status === 200 && r.body.length >= 1 && r.body.every((o) => o.buyerName === r.body[0].buyerName));
    ok('…and the other resident\'s list is empty', ((await api('GET', '/api/portal/ticket-orders', null, other)).body || []).length === 0);
    ok('A resident cannot get a wallet pass for someone else\'s ticket', (await api('GET', `/api/portal/tickets/${ro.tickets[0].id}/apple-wallet`, null, other)).status === 404 && (await api('GET', `/api/portal/tickets/${ro.tickets[0].id}/apple-wallet`, null, rt)).status === 200);
    r = await api('POST', '/api/portal/ticket-refund-quote', { ticketIds: [ro.tickets[0].id] }, rt);
    ok('The resident is told what the policy gives back before choosing', r.status === 200 && r.body.pct === 100 && near(r.body.credit, 15));
    r = await api('POST', '/api/portal/ticket-refunds', { ticketIds: [ro.tickets[0].id], mode: 'credit', overridePct: 100 }, rt);
    ok('…and turns a ticket into a credit themselves, under the policy only', r.status === 200 && r.body.mode === 'credit' && near(r.body.amount, 15));
    ok('Their credits are their own', ((await api('GET', '/api/portal/ticket-credits', null, rt)).body || []).some((c) => near(c.remaining, 15)) && ((await api('GET', '/api/portal/ticket-credits', null, other)).body || []).length === 0);
    ok('…and they cannot return someone else\'s ticket', (await api('POST', '/api/portal/ticket-refunds', { ticketIds: [ro.tickets[1].id], mode: 'refund' }, other)).status === 404);
    r = await api('GET', '/api/portal/ticket-seasons', null, rt);
    ok('Seasons and bundles on sale are listed for residents', r.status === 200 && r.body.some((s) => s.kind === 'bundle'));
    ok('A held order in the app can be cancelled by its owner', await (async () => { const h = (await api('POST', '/api/portal/ticket-orders', { eventId: ev3.id, items: [{ ticketTypeId: ev3.types[0].id, quantity: 1 }] }, rt)).body; return (await api('POST', `/api/portal/ticket-orders/${h.id}/cancel`, null, rt)).body?.status === 'cancelled'; })());
    await tdb.query(`INSERT INTO property.ticket_season_pass (pass_number, season_id, order_id, customer_id, holder_name, status) SELECT 'SPX1', $1, o.id, $2, 'X', 'active' FROM property.ticket_order o WHERE o.customer_id=$2 LIMIT 1`, [season, custId]);
    const myPass = await val(`SELECT id FROM property.ticket_season_pass WHERE pass_number='SPX1'`);
    ok('A resident redeems their own season pass, and nobody else can', (await api('POST', `/api/portal/season-passes/${myPass}/redeem`, { eventId: ev3.id }, other)).status === 404 && (await api('POST', `/api/portal/season-passes/${myPass}/redeem`, { eventId: ev3.id }, rt)).status === 200);
    ok('A Google Wallet link is only for the resident\'s own ticket', (await api('GET', `/api/portal/tickets/${ro.tickets[1].id}/google-wallet`, null, other)).status === 404 && /pay\.google\.com/.test((await api('GET', `/api/portal/tickets/${ro.tickets[1].id}/google-wallet`, null, rt)).body?.url || ''));

    section('11. Another ticketing platform\'s events and sales (BR-T0)');
    r = await api('POST', '/api/ticketing/settings', { external: { platform: 'Humanitix', baseUrl: `http://127.0.0.1:${SIM_PORT}`, authType: 'bearer', secret: 'hx-key-123', eventsPath: '/v1/events', salesPath: '/v1/orders',
      fieldMap: { items: 'data', eventId: '_id', eventTitle: 'title', eventStart: 'date', eventVenue: 'location.name', saleId: '_id', saleEventId: 'eventId', buyerName: 'buyer.name', buyerEmail: 'buyer.email', quantity: 'qty', amount: 'totals.gross', purchasedAt: 'createdAt' } } }, g);
    ok('The platform\'s address, key (sealed) and field names are set', r.status === 200 && r.body.external.hasSecret === true);
    r = await api('POST', '/api/ticketing/external/sync', {}, g);
    ok('Its events and sales are pulled in, and a buyer is matched to the customer by email', r.status === 200 && r.body.events === 1 && r.body.sales === 2 && r.body.matchedToCustomers === 1, msgOf(r));
    r = await api('GET', '/api/ticketing/external', null, g);
    ok('The platform\'s events are reported with their tickets and takings', r.body?.[0]?.title === 'Riverside Jazz' && r.body[0].tickets === 4 && near(r.body[0].gross, 112));
    r = await api('GET', `/api/ticketing/customers/${custId}`, null, g);
    ok('The customer\'s record shows the tickets bought here and on the platform', r.body.orders.length >= 3 && r.body.external.length === 1 && r.body.external[0].quantity === 3);
    await api('POST', '/api/ticketing/external/sync', {}, g);
    ok('Syncing again does not double the sales', await val(`SELECT count(*)::int FROM property.ticket_external_sale`) === 2);

    section('12. Reports, a cancelled event, and permissions');
    r = await api('GET', `/api/ticketing/events/${ev.id}/report`, null, g);
    ok('The event report gives sales by type and channel, early-bird sales, refunds and who arrived', r.status === 200 && r.body.byType.some((t) => t.type === 'Adult' && t.earlyBird === 2) && r.body.byChannel.some((c) => c.channel === 'counter') && r.body.totals.checkedIn === 2, JSON.stringify(r.body).slice(0, 300));
    ok('Credits still held are reported, for finance to carry', (await api('GET', '/api/ticketing/credits/outstanding', null, g)).body?.held >= 15);
    const validBefore = await val(`SELECT count(*)::int FROM property.ticket WHERE event_id=$1 AND status='valid'`, [ev3.id]);
    r = await api('POST', `/api/ticketing/events/${ev3.id}/status`, { status: 'cancelled' }, g);
    ok('The council cancelling an event refunds every unused ticket in full, whatever the policy', r.status === 200 && r.body.refunded === validBefore && await val(`SELECT count(*)::int FROM property.ticket WHERE event_id=$1 AND status='valid'`, [ev3.id]) === 0, msgOf(r));
    const mk = async (u, n, perms) => { const role = (await api('POST', '/api/roles', { name: n, permissions: perms }, g)).body?.id; await api('POST', '/api/users', { username: u, password: 'copper-kettle-marigold-4', displayName: n, roleId: role, mustChangePassword: false }, g); return login(u, 'copper-kettle-marigold-4'); };
    const boxOffice = await mk('tk_box', 'Box office', ['venue.view', 'venue.edit']);
    ok('Box office staff sell and check in, but cannot change the settings or the wallet certificates', (await api('GET', '/api/ticketing/events', null, boxOffice)).status === 200 && (await api('POST', '/api/ticketing/settings', { enabled: false }, boxOffice)).status === 403 && (await api('POST', '/api/ticketing/seat-maps', { name: 'x', rows: [{ row: 'A', seats: 1 }] }, boxOffice)).status === 403);
    ok('Every order, ticket and credit change is in the audit trail', Number(await val(`SELECT count(*)::int FROM audit.audit_log WHERE entity_table IN ('ticket_order','ticket','ticket_credit')`)) > 20);
    r = await api('GET', '/api/ticketing/orders?q=walk', null, g);
    ok('Orders can be found by buyer name', r.body?.some((o) => o.buyerName === 'Walk In'));
    ok('Seasons are listed with what has sold', ((await api('GET', '/api/ticketing/seasons', null, g)).body || []).some((s) => s.kind === 'season' && s.sold >= 1));
    ok('The seat maps are listed', ((await api('GET', '/api/ticketing/seat-maps', null, g)).body || []).some((m) => m.seats === 10));
    r = await api('POST', '/api/ticketing/orders', { channel: 'counter', eventId: sev.id, items: [{ ticketTypeId: sAdult, seatIds: [seat('B', 4)] }] }, g);
    ok('An unpaid order is cancelled and its seat goes back', (await api('POST', `/api/ticketing/orders/${r.body.id}/cancel`, null, g)).body?.status === 'cancelled' && (await api('GET', `/api/ticketing/events/${sev.id}`, null, g)).body.seats.find((s) => s.row === 'B' && s.number === 4).status === 'available');
  } catch (e) {
    fail++; fails.push('suite crashed');
    console.error('\n  ✗  The suite crashed: ' + (e && e.stack || e));
  }
  console.log(`\n  TICKETING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fails.length) console.log('Failed: ' + fails.join(' | '));
  try { await tdb.end(); } catch {}
  try { fs.unlinkSync(keyring); } catch {}
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})();
