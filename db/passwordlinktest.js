#!/usr/bin/env node
/* =============================================================================
 * passwordlinktest.js: GIVING A RESIDENT A PASSWORD, ON SCREEN OR BY EMAIL.
 *
 * An officer pressed Generate Password for a resident and two things went
 * wrong: the password vanished from the screen before it could be read (it was
 * in a message that clears itself after six seconds), and the timeline said an
 * email had been sent when nothing had been. This suite pins the repair:
 *
 *   - Show a password: returned once, works at sign-in, voids any emailed link,
 *     signs the account out everywhere, and the timeline says it was SHOWN,
 *     not emailed.
 *   - Email a one-time link (portal-password/password-link.service.ts): only
 *     the hash is stored, the link works once, expires, is replaced by a newer
 *     one, refuses a weak password without spending itself, proves the email
 *     address, signs out everywhere, and is never claimed as sent when email
 *     is not set up.
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node 18+ (built-in fetch).'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const TEST_DB = 'lgerp_passwordlinktest';
const PORT = 4314;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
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
async function api(method, p, body, bearer) {
  const headers = { ...H };
  const t = bearer === undefined ? tok : bearer;
  if (t) headers.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, body: j, text };
}
const P = (p, b) => api('POST', p, b);
const pub = (p, b) => api('POST', p, b, null);
const msgOf = (r) => String(r.body?.message || r.text || '');

/* Just enough SMTP for nodemailer, keeping what it receives. The same sink
   custtest.js uses. */
function startSmtpSink() {
  const messages = [];
  const server = net.createServer((sock) => {
    let inData = false; let buf = '';
    sock.write('220 localhost ESMTP sink\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let progress = true;
      while (progress) {
        progress = false;
        if (inData) {
          const idx = buf.indexOf('\r\n.\r\n');
          if (idx !== -1) { messages.push(buf.slice(0, idx)); buf = buf.slice(idx + 5); inData = false; sock.write('250 OK queued\r\n'); progress = true; }
        } else {
          const nl = buf.indexOf('\r\n');
          if (nl !== -1) {
            const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
            const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 localhost\r\n');
            else if (cmd === 'DATA') { sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); inData = true; }
            else if (cmd === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
            else sock.write('250 OK\r\n');
            progress = true;
          }
        }
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, messages,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}
/** The token out of a raw message, undoing quoted-printable soft breaks. */
function tokenIn(raw) {
  const flat = String(raw).replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
  const m = flat.match(/#setPassword=([A-Za-z0-9_-]{30,})/);
  return m ? m[1] : null;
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
  delete env.LGERP_ENVIRONMENT;
  console.log('LGERP resident password self-test, building a throwaway test database…');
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
    { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, LGERP_RESIDENT_APP_URL: 'https://residents.example.test/' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { if ((await fetch(BASE + '/health')).ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  tok = (await P('/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const db = quietPool({ connectionString: testUrl.toString() });
  const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
  const num = async (sql, p = []) => Number(Object.values((await one(sql, p)) || { n: 0 })[0]);
  let sink = null;

  try {
    section('1. A RESIDENT TO GIVE A PASSWORD TO');
    const made = await P('/api/customers', { kind: 'person', first_name: 'Nadia', last_name: 'Selwyn', email: 'nadia.selwyn@example.com' });
    let custId = made.body?.id;
    if (!custId) {
      custId = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name, email)
                             VALUES ('person','Nadia','Selwyn','Nadia Selwyn','nadia.selwyn@example.com') RETURNING id`)).id;
    }
    ok('The customer exists, with an email address', !!custId, `HTTP ${made.status}`);
    const noEmail = (await one(`INSERT INTO property.customer (kind, first_name, last_name, full_name)
                                  VALUES ('person','Ola','Nomail','Ola Nomail') RETURNING id`)).id;

    section('2. EMAIL NOT SET UP: NOTHING CLAIMS AN EMAIL WAS SENT');
    await api('PATCH', '/api/email/settings', { enabled: false });
    const commsBefore = await num(`SELECT count(*) AS n FROM property.communication WHERE record_id=$1 AND kind='email'`, [custId]);
    const notSent = await P(`/api/customers/${custId}/portal-password-link`, {});
    ok('Sending a link with email not set up is refused', notSent.status === 400, `HTTP ${notSent.status}`);
    ok('…and says, in words, that no email was sent and why', /No email was sent/.test(msgOf(notSent)) && /set up/i.test(msgOf(notSent)), msgOf(notSent).slice(0, 160));
    ok('…and offers the on-screen alternative', /show a password on screen/i.test(msgOf(notSent)));
    ok('…and leaves no live link behind',
      (await num(`SELECT count(*) AS n FROM property.portal_password_link l JOIN property.portal_account a ON a.id=l.account_id
                   WHERE a.customer_id=$1 AND l.used_at IS NULL AND l.voided_at IS NULL`, [custId])) === 0);
    ok('…and writes no email on the timeline',
      (await num(`SELECT count(*) AS n FROM property.communication WHERE record_id=$1 AND kind='email'`, [custId])) === commsBefore);
    const noAddr = await P(`/api/customers/${noEmail}/portal-password-link`, {});
    ok('A customer with no email address is refused with a reason', noAddr.status === 400 && /no email address/i.test(msgOf(noAddr)), msgOf(noAddr));

    section('3. EMAIL SET UP: THE LINK GOES, AND ONLY ITS HASH IS KEPT');
    sink = await startSmtpSink();
    await api('PATCH', '/api/email/settings', { enabled: true, host: '127.0.0.1', port: sink.port, secure: false, fromEmail: 'council@demo.nsw.gov.au', fromName: 'DEMO Council' });
    const sent = await P(`/api/customers/${custId}/portal-password-link`, {});
    ok('An officer can email a one-time link', sent.status < 300 && sent.body?.sent === true, `HTTP ${sent.status} ${msgOf(sent).slice(0, 160)}`);
    ok('…to the customer’s address, saying how long it lasts', sent.body?.to === 'nadia.selwyn@example.com' && sent.body?.expiresInHours === 24);
    /* Build 49: wait for THE email carrying a link, not for any email at all, and
       take the newest one that carries a link. With suites running side by side
       an unrelated message can arrive in between, and the old "last message"
       then belonged to something else. */
    const mailAfter = async (n) => {
      for (let i = 0; i < 100 && !sink.messages.slice(n).some((m) => tokenIn(m)); i++) await sleep(100);
      return [...sink.messages.slice(n)].reverse().find((m) => tokenIn(m)) || '';
    };
    const raw = await mailAfter(0);
    const token = tokenIn(raw);
    ok('The email arrived, carrying the link', !!token, raw.slice(0, 80));
    ok('…which opens the resident app at its configured address', /https:\/\/residents\.example\.test\/#setPassword=/.test(raw.replace(/=\r?\n/g, '').replace(/=3D/gi, '=')));
    ok('…with the token in the fragment, which a browser never sends to a server', !/[?&]setPassword=/.test(raw.replace(/=\r?\n/g, '').replace(/=3D/gi, '=')));
    ok('…and no password in it', !/temporary password/i.test(raw));
    const row = await one(`SELECT l.* FROM property.portal_password_link l JOIN property.portal_account a ON a.id=l.account_id WHERE a.customer_id=$1 ORDER BY l.created_at DESC LIMIT 1`, [custId]);
    ok('The link is stored as a SHA-256 of the token, never the token',
      row && row.token_hash === crypto.createHash('sha256').update(token || '').digest('hex') && row.token_hash !== token);
    const acct = await one(`SELECT * FROM property.portal_account WHERE customer_id=$1`, [custId]);
    ok('An account was made for the resident, with no password until they choose one', acct && acct.password_hash == null);
    const comm = await one(`SELECT * FROM property.communication WHERE record_id=$1 AND kind='email' ORDER BY created_at DESC LIMIT 1`, [custId]);
    ok('The timeline records the email', !!comm);
    ok('…without the link in it', comm && !String(comm.body || '').includes(token || 'x') && /one-time link/.test(String(comm.body || '')), String(comm?.body || '').slice(0, 120));
    ok('The account’s security history says the council sent a link',
      (await num(`SELECT count(*) AS n FROM property.portal_account_event WHERE account_id=$1 AND event='password_link_sent'`, [acct.id])) === 1);

    section('4. THE RESIDENT OPENS THE LINK');
    const chk = await pub('/api/portal/password-link/check', { token });
    ok('The link checks out with no session at all', chk.status < 300 && chk.body?.valid === true, `HTTP ${chk.status} ${msgOf(chk)}`);
    ok('…and shows the address masked, enough to recognise and not to harvest', /^na\*+@example\.com$/.test(chk.body?.email || ''), chk.body?.email);
    for (const bad of ['', 'short', 'x'.repeat(43), crypto.randomBytes(32).toString('base64url')]) {
      const r = await pub('/api/portal/password-link/check', { token: bad });
      ok(`A made-up token is refused with the same sentence (${bad.length} chars)`, r.status === 400 && /not valid/.test(msgOf(r)));
    }
    const weak = await pub('/api/portal/password-link/use', { token, password: 'password' });
    ok('A password the policy refuses is refused', weak.status === 400, msgOf(weak).slice(0, 120));
    ok('…without spending the link', (await pub('/api/portal/password-link/check', { token })).status < 300);

    // A session from before, which choosing a password must end.
    await db.query(`INSERT INTO property.portal_session (account_id, token_hash, expires_at, user_agent) VALUES ($1,'old-device', now() + interval '14 days','Old/1.0')`, [acct.id]);
    const CHOSEN = 'copper kettle garden lantern';
    const used = await pub('/api/portal/password-link/use', { token, password: CHOSEN });
    ok('A good password is accepted', used.status < 300 && used.body?.ok === true, `HTTP ${used.status} ${msgOf(used).slice(0, 160)}`);
    const login = await pub('/api/portal/login', { email: 'nadia.selwyn@example.com', password: CHOSEN });
    ok('…and the resident can sign in with it', login.status < 300 && !!login.body?.token, `HTTP ${login.status}`);
    ok('…and every older session was ended',
      (await num(`SELECT count(*) AS n FROM property.portal_session WHERE account_id=$1 AND token_hash='old-device'`, [acct.id])) === 0);
    ok('…and opening the link proved the email address',
      (await one(`SELECT email_verified FROM property.portal_account WHERE id=$1`, [acct.id])).email_verified === true);
    ok('…and the security history says so',
      (await num(`SELECT count(*) AS n FROM property.portal_account_event WHERE account_id=$1 AND event='password_set_by_link'`, [acct.id])) === 1);
    const again = await pub('/api/portal/password-link/use', { token, password: 'another good long phrase' });
    ok('The same link cannot be used twice', again.status === 400 && /already been used/.test(msgOf(again)), msgOf(again));

    section('5. A NEWER LINK REPLACES AN OLDER ONE, AND LINKS EXPIRE');
    let mark = sink.messages.length;
    await P(`/api/customers/${custId}/portal-password-link`, {});
    const first = tokenIn(await mailAfter(mark));
    mark = sink.messages.length;
    await P(`/api/customers/${custId}/portal-password-link`, {});
    const second = tokenIn(await mailAfter(mark));
    ok('Two links were sent', !!first && !!second && first !== second);
    const old = await pub('/api/portal/password-link/check', { token: first });
    ok('The older one now says a newer link was sent', old.status === 400 && /newer link/.test(msgOf(old)), msgOf(old));
    await db.query(`UPDATE property.portal_password_link SET expires_at = now() - interval '1 minute' WHERE token_hash=$1`,
      [crypto.createHash('sha256').update(second).digest('hex')]);
    const expired = await pub('/api/portal/password-link/check', { token: second });
    ok('An expired link says it has expired', expired.status === 400 && /expired/.test(msgOf(expired)), msgOf(expired));
    ok('…and cannot set a password', (await pub('/api/portal/password-link/use', { token: second, password: 'yet another good long phrase' })).status === 400);

    section('6. SHOW A PASSWORD ON SCREEN');
    mark = sink.messages.length;
    await P(`/api/customers/${custId}/portal-password-link`, {});
    const pending = tokenIn(await mailAfter(mark));
    await sleep(300);   // anything else that link set off has landed before counting
    const emailsBefore = sink.messages.length;
    await db.query(`INSERT INTO property.portal_session (account_id, token_hash, expires_at, user_agent) VALUES ($1,'counter-before', now() + interval '14 days','Old/1.0')`, [acct.id]);
    const shown = await P(`/api/customers/${custId}/portal-password`, {});
    ok('A password is returned once, to be shown to the officer', shown.status < 300 && !!shown.body?.password, `HTTP ${shown.status}`);
    ok('…in three groups of four with no easily misread characters', /^[a-km-zA-HJ-NP-Z2-9]{4}-[a-km-zA-HJ-NP-Z2-9]{4}-[a-km-zA-HJ-NP-Z2-9]{4}$/.test(shown.body?.password || ''), shown.body?.password);
    ok('…and it works at sign-in', (await pub('/api/portal/login', { email: shown.body.email, password: shown.body.password })).status < 300);
    ok('…and the password chosen from the link no longer does', (await pub('/api/portal/login', { email: 'nadia.selwyn@example.com', password: CHOSEN })).status === 401);
    ok('No email was sent for it', sink.messages.length === emailsBefore);
    const note = await one(`SELECT * FROM property.communication WHERE record_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1`, [custId]);
    ok('The timeline says the password was SHOWN, not emailed',
      note && note.kind === 'note' && note.direction === 'internal' && /No email was sent/.test(note.body), `${note?.kind} ${note?.direction} ${String(note?.body).slice(0, 80)}`);
    ok('…and never contains the password', note && !String(note.body).includes(shown.body.password));
    ok('Any emailed link still out stops working', (await pub('/api/portal/password-link/check', { token: pending })).status === 400);
    ok('Every older session was ended',
      (await num(`SELECT count(*) AS n FROM property.portal_session WHERE account_id=$1 AND token_hash='counter-before'`, [acct.id])) === 0);

    section('7. THE APPS');
    const screen = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'src', 'CustomerScreen.tsx'), 'utf8');
    ok('The staff screen shows the password in a drawer that stays open, not a self-clearing message',
      /function ResidentPassword/.test(screen) && !/flash\(`New password for/.test(screen));
    for (const app of ['MobileApp', 'mobile']) {
      const nav = fs.readFileSync(path.join(__dirname, '..', 'apps', app, 'src', 'navigation', 'RootNavigator.tsx'), 'utf8');
      ok(`The resident app (${app}) opens the Choose your password screen from the link`, /takeSetPasswordToken\(\)/.test(nav) && /<SetPasswordScreen/.test(nav));
    }
    const dist = path.join(__dirname, '..', 'apps', 'mobile', 'dist');
    if (fs.existsSync(dist)) {
      const js = [];
      const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) js.push(p); } };
      walk(dist);
      ok('…and the built resident app carries it', js.some((p) => fs.readFileSync(p, 'utf8').includes('/api/portal/password-link/use')));
    }
  } catch (e) {
    ok('The suite ran to the end', false, e.stack || e.message);
  } finally {
    try { if (sink) await sink.close(); } catch {}
    try { await db.end(); } catch {}
    await cleanup(admin);
  }
  console.log(`\nRESIDENT PASSWORD RESULT: ${pass} passed, ${fail} failed`);
  if (fail) { console.log('Failed:\n  ' + fails.join('\n  ')); process.exit(1); }
  process.exit(0);
})();
