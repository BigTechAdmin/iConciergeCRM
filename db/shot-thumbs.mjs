/* Screenshot: the photo a resident uploads now shows as a thumbnail on the card
 * in "My Service Requests".
 *
 * The regression this proves fixed: a photo taken on a real phone is a few
 * hundred KB to several MB, far past the size the server will inline, so the
 * list card had nothing to draw and the resident saw a card with no picture —
 * which reads as "my upload failed". The fix pulls the thumbnail the camera
 * already embedded in the photo's EXIF into `sr_attachment.thumb_data` at upload
 * time; the list endpoint hands it back as a `thumb` data URL, and the card
 * renders thumb → signed `photoUrl` → a labelled placeholder.
 *
 * So the shot lodges three requests as one resident — two with full-size photos
 * that carry an embedded thumbnail, one with no photo at all — and photographs
 * the list, so the picture shows both the fixed state and the honest empty one
 * beside it. Drives the shipped PWA bundle in apps/mobile/dist, like the other
 * shot-*.mjs scripts.
 */
import { Pool } from 'pg';
import { spawn, execSync } from 'child_process';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const TEST_DB = 'lgerp_shot_thumbs';
const API_PORT = 3000;          // the PWA bundle targets localhost:3000
const WEB_PORT = 4198;
const OUT = path.join(ROOT, 'shots'); fs.mkdirSync(OUT, { recursive: true });
const src = process.env.DATABASE_URL;
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------------------
 * The pictures.
 *
 * These two are genuine small JPEGs (160×120), made once offline and pasted
 * here, so what ends up on the card is a real decodable photograph rather than
 * a grey square we invented at both ends. They are deliberately legible at the
 * 76 px the card draws them at — a road with a cone and a pothole, and a fallen
 * limb on a verge — because a screenshot of an unrecognisable smudge proves
 * nothing to a human reader.
 * ------------------------------------------------------------------------ */
const POTHOLE_THUMB_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAcFBQYFBAcGBgYIBwcICxILCwoKCxYPEA0SGhYbGhkWGRgcICgiHB4mHhgZIzAkJiorLS4tGyIyNT' +
  'EsNSgsLSz/2wBDAQcICAsJCxULCxUsHRkdLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCz/wAARCAB4' +
  'AKADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhBy' +
  'JxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKT' +
  'lJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAA' +
  'AAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRom' +
  'JygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExc' +
  'bHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDWooor5484KKKKACiiigAooooAKKKKACiiigAooooAKKKKACii' +
  'igAooooAv/2JqH/Pv/4+v+NH9iah/wA+/wD4+v8AjWr/AMJZov8Az+/+Qn/wo/4SzRf+f3/yE/8AhXqfU4eZ1exiZX9iah/z7/8Aj6/40f2JqH' +
  '/Pv/4+v+Nav/CWaL/z+/8AkJ/8KP8AhLNF/wCf3/yE/wDhR9Th5h7GJlf2JqH/AD7/APj6/wCNH9iah/z7/wDj6/41q/8ACWaL/wA/v/kJ/wDC' +
  'j/hLNF/5/f8AyE/+FH1OHmHsYmV/Ymof8+//AI+v+NH9iah/z7/+Pr/jWr/wlmi/8/v/AJCf/Cj/AISzRf8An9/8hP8A4UfU4eYexiZX9iah/w' +
  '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' +
  '==';
const TREE_THUMB_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAcFBQYFBAcGBgYIBwcICxILCwoKCxYPEA0SGhYbGhkWGRgcICgiHB4mHhgZIzAkJiorLS4tGyIyNT' +
  'EsNSgsLSz/2wBDAQcICAsJCxULCxUsHRkdLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCz/wAARCAB4' +
  'AKADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhBy' +
  'JxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKT' +
  'lJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAA' +
  'AAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRom' +
  'JygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExc' +
  'bHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD0OiiivoDwQooooAKKKKACiiigAooooAKKKKACiiigAooooAKK' +
  'KKACiiigAooooAKKKKACiiuM8Q+LHMrWumS7UXIeZerdsKfT3/L358RiIYePNMDqbzVLLTwTdXMcRAB2k5YjOMhRyapp4p0Z3VBegFjgZRgPzI' +
  'wK81orw5ZvUv7sVYVz12KaKeISQyJLG3RkYEH8RT68ns7650+4E9rKYpACMjnI9CDwa9A0TxDb6rZs0jJDPCu6VScAD+8M9v5fkT6WFzCFd8st' +
  'GO5sUVlS+JtHhlMbXyFh3RWYfmARViz1nTtQIW2u43ckgITtY8Z4BwTXaq9KT5VJX9QLtFFFagFFFFABRRRQAUUUUAFU9S1W00qASXUm3dnaoG' +
  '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';

/* buildExifJpeg — copied verbatim from db/portaltest.js (§4b-thumb), which is
 * where this byte layout is explained and tested. Wraps `thumb` in the EXIF
 * APP1 block of a much larger JPEG, exactly the way a phone camera does:
 *   SOI, APP1 ("Exif\0\0" + TIFF: IFD0, then IFD1 naming the thumbnail's
 *   compression / offset / length), padding comment segments to make the file
 *   the size a real photo is, then SOS/EOI. */
function buildExifJpeg(thumb, o = {}) {
  const little = o.little !== false;
  const w16 = (b, at, v) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const w32 = (b, at, v) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  const ifd0At = 8, ifd1At = ifd0At + 2 + 12 + 4, thumbAt = ifd1At + 2 + 3 * 12 + 4;
  const tiff = Buffer.alloc(thumbAt + thumb.length, 0);
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  w16(tiff, 2, 42);
  w32(tiff, 4, ifd0At);
  w16(tiff, ifd0At, 1);                                    // IFD0: one harmless entry (Orientation)
  w16(tiff, ifd0At + 2, 0x0112); w16(tiff, ifd0At + 4, 3); w32(tiff, ifd0At + 6, 1); w16(tiff, ifd0At + 10, 1);
  w32(tiff, ifd0At + 14, ifd1At);                          // → IFD1, the thumbnail directory
  w16(tiff, ifd1At, 3);
  const entry = (i, tag, type, value) => {
    const at = ifd1At + 2 + i * 12;
    w16(tiff, at, tag); w16(tiff, at + 2, type); w32(tiff, at + 4, 1);
    if (type === 3) w16(tiff, at + 8, value); else w32(tiff, at + 8, value);
  };
  entry(0, 0x0103, 3, 6);                                  // Compression: 6 = JPEG
  entry(1, 0x0201, 4, thumbAt);                            // where the thumbnail starts
  entry(2, 0x0202, 4, thumb.length);                       // how long it is
  thumb.copy(tiff, thumbAt);

  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.alloc(4 + payload.length);
  app1[0] = 0xff; app1[1] = 0xe1;
  app1.writeUInt16BE(2 + payload.length, 2);
  payload.copy(app1, 4);

  const pad = [];
  for (let i = 0; i < (o.padSegments ?? 5); i++) {         // ~300 KB — a phone photo, not a test fixture
    const body = Buffer.alloc(60000, 0x20);
    const head = Buffer.alloc(4); head[0] = 0xff; head[1] = 0xfe; head.writeUInt16BE(2 + body.length, 2);
    pad.push(head, body);
  }
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, ...pad, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])]);
}

const DIST = path.join(ROOT, 'apps', 'mobile', 'dist');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
function serveWeb() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); let f = path.join(DIST, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(WEB_PORT);
}

let apiProc, webServer, admin, tdb;
async function cleanup() {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (webServer) webServer.close(); } catch {}
  try { if (tdb) await tdb.end(); } catch {}
  await sleep(500);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  admin = new Pool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('Building a throwaway DB for the thumbnail screenshot…');
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' });
  execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' });

  const mainJs = path.join(ROOT, 'apps', 'api', 'dist', 'main.js');
  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  apiProc = spawn('node', [mainJs], { env: { ...env, PORT: String(API_PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(`http://127.0.0.1:${API_PORT}/health`); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('API did not start'); await cleanup(); process.exit(2); }

  const BASE = `http://127.0.0.1:${API_PORT}`;
  const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
  tdb = new Pool({ connectionString: testUrl.toString() });

  // A resident with a property, so a location-required request can be lodged.
  const cust = (await tdb.query(`SELECT id, email FROM property.customer WHERE is_active ORDER BY created_at LIMIT 1`)).rows[0];
  const email = cust?.email || 'demo.resident@example.com';
  await tdb.query(`UPDATE property.customer SET email=$1 WHERE id=$2`, [email, cust.id]);
  const prop = (await tdb.query(`SELECT id, formatted_address FROM property.property ORDER BY property_number LIMIT 1`)).rows[0];
  await tdb.query(`INSERT INTO property.property_role (property_id, customer_id, role, is_current) VALUES ($1,$2,'owner',true) ON CONFLICT DO NOTHING`, [prop.id, cust.id]);

  const reg = await fetch(`${BASE}/api/portal/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'harbour-fig-42', firstName: 'Demo', lastName: 'Resident' }) });
  const regBody = await reg.json().catch(() => null);
  const login = await fetch(`${BASE}/api/portal/login`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'harbour-fig-42' }) });
  const loginBody = await login.json().catch(() => null);
  const tok = regBody?.token || loginBody?.token;
  if (!tok) {
    console.error(`Could not sign the resident in as ${email} — register ${reg.status} ${JSON.stringify(regBody).slice(0, 200)}; login ${login.status} ${JSON.stringify(loginBody).slice(0, 200)}`);
    await cleanup(); process.exit(2);
  }

  const typeId = async (code) => (await tdb.query(`SELECT id FROM property.sr_request_type WHERE code=$1`, [code])).rows[0]?.id;
  const lodge = async (code, description, buf, filename) => {
    const body = { typeId: await typeId(code), description, propertyId: prop.id };
    if (buf) body.image = { dataBase64: buf.toString('base64'), contentType: 'image/jpeg', filename };
    const r = await fetch(`${BASE}/api/portal/service-requests`, { method: 'POST', headers: { ...H, Authorization: 'Bearer ' + tok }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    console.log(`  lodged ${code}: ${r.status}${buf ? ` (photo ${buf.length} bytes)` : ' (no photo)'}`);
    if (r.status >= 300) console.log('   ', JSON.stringify(j).slice(0, 300));
    return j?.id;
  };

  const potholeJpeg = buildExifJpeg(Buffer.from(POTHOLE_THUMB_B64, 'base64'));
  const treeJpeg = buildExifJpeg(Buffer.from(TREE_THUMB_B64, 'base64'));
  await lodge('GRAFFITI', 'Tagging on the underpass wall near the shops.', null, null);
  await lodge('TREE_MAINT', 'A large limb has come down across the verge after last night’s wind.', treeJpeg, 'IMG_0518.JPG');
  await lodge('POTHOLE', 'Deep pothole in the westbound lane, right where the cone is.', potholeJpeg, 'IMG_0421.JPG');

  // What the list endpoint actually hands the card — printed, so a failed shot
  // can be told apart from a failed fix without guessing.
  const list = await (await fetch(`${BASE}/api/portal/service-requests`, { headers: { ...H, Authorization: 'Bearer ' + tok } })).json();
  for (const r of list) console.log(`  list ${r.referenceNumber}: hasPhoto=${r.hasPhoto} thumb=${r.thumb ? r.thumb.slice(0, 30) + `… (${r.thumb.length} chars)` : 'none'} photoUrl=${r.photoUrl ? 'yes' : 'no'}`);

  webServer = serveWeb(); await sleep(500);
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 402, height: 860 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('PAGE ERR:', m.text().slice(0, 200)); });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle' });
  await sleep(2500);

  const inputs = page.locator('input');
  await inputs.nth(0).fill(email);
  await inputs.nth(1).fill('harbour-fig-42');
  await page.getByText('Sign in', { exact: false }).filter({ visible: true }).first().click();
  await sleep(3500);

  const tap = async (label, ms = 1800) => {
    const l = page.getByText(label, { exact: false }).filter({ visible: true });
    if (await l.count()) { await l.first().click(); await sleep(ms); return true; }
    console.log('  (no control)', label); return false;
  };
  await tap('Service Requests');
  await sleep(1500);
  // Wait for the <img> elements to have actually decoded, so the shot is not
  // taken of three empty squares that were about to fill in.
  try {
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('img')].filter((i) => (i.currentSrc || i.src || '').startsWith('data:image'));
      return imgs.length >= 2 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    }, { timeout: 15000 });
  } catch { console.log('  (thumbnail <img> did not decode in time)'); }
  const imgs = await page.evaluate(() => [...document.querySelectorAll('img')]
    .map((i) => ({ src: (i.currentSrc || i.src || '').slice(0, 24), w: i.naturalWidth, h: i.naturalHeight, box: Math.round(i.getBoundingClientRect().width) }))
    .filter((i) => i.src.startsWith('data:image')));
  console.log('  decoded thumbnails on screen:', JSON.stringify(imgs));

  await page.screenshot({ path: path.join(OUT, 'thumb-01-service-requests-AFTER.png') });
  console.log('  saved thumb-01-service-requests-AFTER.png');

  await browser.close();
  await cleanup();
  console.log('Done.');
  process.exit(0);
})().catch(async (e) => { console.error('thumbnail screenshot run failed:', e.message); try { await cleanup(); } catch {} process.exit(1); });
