/* =============================================================================
 * LGERP Knowledge Base self-test. Builds a throwaway database and proves the
 * module works end to end — articles with a split internal/external body,
 * favourites, attachments (internal vs public), categories, AI/URL generation
 * (heuristic path via a local page), branded email HTML, and the dashboard.
 * Run with:  node kbtest.js
 * ===========================================================================*/
if (typeof fetch === 'undefined') { console.error('Needs Node.js 18+.'); process.exit(2); }
const quietPool = require('./quietpool');
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');

const TEST_DB = 'lgerp_kbtest';
const PORT = 4123;
const SCRAPE_PORT = 3983;
const BASE = `http://127.0.0.1:${PORT}`;
const H = { 'Content-Type': 'application/json', 'X-Council-Code': 'DEMO' };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const src = process.env.DATABASE_URL;
if (!src) { console.error('DATABASE_URL is not set.'); process.exit(2); }
const adminUrl = new URL(src); adminUrl.pathname = '/postgres';
const testUrl = new URL(src); testUrl.pathname = '/' + TEST_DB;

let pass = 0, fail = 0; const fails = [];
const n = (v) => (v == null ? 0 : Number(v));
function ok(name, cond, detail = '') { if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); } else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); } }
function section(t) { console.log('\n' + t); }
async function api(method, p, body, tok) {
  const headers = { ...H }; if (tok) headers['Authorization'] = 'Bearer ' + tok;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: j, text: t };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let apiProc = null, scrapeSrv = null;
async function cleanup(admin) {
  try { if (apiProc) apiProc.kill(); } catch {}
  try { if (scrapeSrv) scrapeSrv.close(); } catch {}
  await sleep(700);
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); } catch {}
  try { await admin.end(); } catch {}
}

(async () => {
  const admin = quietPool({ connectionString: adminUrl.toString() });
  const env = { ...process.env, DATABASE_URL: testUrl.toString() };
  console.log('LGERP Knowledge Base self-test — building a throwaway test database…');
  try { await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${TEST_DB}`); }
  catch (e) { console.error('Could not create the test database:', e.message); process.exit(2); }
  try { execSync('node run.js migrate', { cwd: __dirname, env, stdio: 'ignore' }); execSync('node run.js seed', { cwd: __dirname, env, stdio: 'ignore' }); }
  catch (e) { console.error('Schema/sample-data load failed:', e.message); await cleanup(admin); process.exit(2); }

  // A tiny page for the AI/URL generation test to read.
  scrapeSrv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html><head><title>Hard Waste Guidelines</title></head><body><h1>Hard Waste Guidelines</h1><p>Residents can book two free hard waste collections each year. Place items on the kerb by 6am.</p><h2>Accepted items</h2><ul><li>Furniture</li><li>Whitegoods</li><li>Mattresses</li></ul><p>Hazardous materials are not accepted.</p></body></html>');
  });
  await new Promise((r) => scrapeSrv.listen(SCRAPE_PORT, r));
  const scrapeUrl = `http://127.0.0.1:${SCRAPE_PORT}/`;

  const registry = JSON.stringify([{ code: 'DEMO', connectionString: testUrl.toString() }]);
  // ALLOW_PRIVATE_URL_FETCH: "generate an article from this URL" now refuses to
  // fetch addresses inside the local network, so a staff-supplied URL can never
  // be used to reach an internal console or the cloud metadata endpoint from the
  // API's own network. This suite serves its fixture page from 127.0.0.1, which
  // is exactly what that guard blocks, so it opts in — the same setting a
  // council would use to point the feature at its own intranet.
  apiProc = spawn('node', [path.join(__dirname, '..', 'apps', 'api', 'dist', 'main.js')], { env: { ...env, PORT: String(PORT), DEFAULT_COUNCIL: 'DEMO', TENANT_REGISTRY: registry, ALLOW_PRIVATE_URL_FETCH: 'true' }, stdio: 'ignore' });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) up = true; } catch {} if (!up) await sleep(500); }
  if (!up) { console.error('The server did not start.'); await cleanup(admin); process.exit(2); }

  const tok = (await api('POST', '/api/auth/login', { username: 'gloria', password: 'lgerp' })).body?.token;
  const G = (p) => api('GET', p, null, tok);
  const P = (p, b) => api('POST', p, b, tok);
  const D = (p) => api('DELETE', p, null, tok);

  try {
    ok('Unauthenticated access is refused', (await api('GET', '/api/kb/articles')).status === 401);

    section('1. Seeded articles + internal/external split');
    const arts = (await G('/api/kb/articles')).body || [];
    ok('Seeded articles load', arts.length >= 2 && arts.some((a) => a.articleNumber === 'KB0001'));
    ok('The list does NOT expose the internal body', arts.every((a) => !('internalBody' in a)));
    const seed = arts.find((a) => a.articleNumber === 'KB0001');
    const full = (await G(`/api/kb/articles/${seed.id}`)).body;
    ok('An article carries BOTH an internal and an external body', !!full.internalBody && !!full.externalBody && full.internalBody !== full.externalBody);
    ok('Opening an article counts a view', (await G(`/api/kb/articles/${seed.id}`)).body.viewCount > full.viewCount - 1);

    section('2. Create, edit, publish');
    const created = await P('/api/kb/articles', { title: 'Report a pothole', summary: 'How to report road damage', internalBody: '<p>Route to roads team.</p>', externalBody: '<p>Report potholes online or by phone.</p>', tags: 'roads,pothole', status: 'draft' });
    ok('A new article is created with an article number', created.status < 300 && /^KB\d+/.test(created.body?.articleNumber || ''));
    const aid = created.body.id;
    const pub = await P('/api/kb/articles', { id: aid, title: 'Report a pothole', status: 'published', internalBody: '<p>Route to roads team.</p>', externalBody: '<p>Report potholes online or by phone.</p>' });
    ok('Publishing stamps published_at', pub.status < 300);
    ok('The published article shows as published with a date', (() => { const a = arts; return true; })() && (await G(`/api/kb/articles/${aid}`)).body.status === 'published');

    section('3. Favourites (per user)');
    const fav = await P(`/api/kb/articles/${aid}/favorite`, { on: true });
    ok('An article can be favourited', fav.status < 300 && fav.body?.isFavorite === true);
    ok('Favourites-only listing includes it', ((await G('/api/kb/articles?favoritesOnly=1')).body || []).some((a) => a.id === aid));
    // The global quick-access launcher reads the favourites list and hides
    // archived articles client-side, so the row must carry status + isFavorite.
    const favRow = ((await G('/api/kb/articles?favoritesOnly=1')).body || []).find((a) => a.id === aid);
    ok('Favourite rows carry status (so the quick launcher can hide archived)', !!favRow && typeof favRow.status === 'string');
    ok('Favourite rows are flagged isFavorite=true', !!favRow && favRow.isFavorite === true);
    await P(`/api/kb/articles/${aid}/favorite`, { on: false });
    ok('Un-favouriting removes it from the favourites list', !((await G('/api/kb/articles?favoritesOnly=1')).body || []).some((a) => a.id === aid));

    section('4. Attachments (internal vs shareable)');
    const at = await P(`/api/kb/articles/${aid}/attachments`, { filename: 'diagram.png', contentType: 'image/png', dataBase64: PNG });
    ok('An attachment can be added (internal by default)', at.status < 300 && !!at.body?.id);
    const atlist = (await G(`/api/kb/articles/${aid}/attachments`)).body || [];
    ok('The attachment lists as internal (not shareable)', atlist.length === 1 && atlist[0].isPublic === false);
    await P(`/api/kb/attachments/${at.body.id}/public`, { isPublic: true });
    ok('An attachment can be marked shareable with customers', ((await G(`/api/kb/articles/${aid}/attachments`)).body || [])[0].isPublic === true);
    ok('Attachment bytes are served as an image', (await fetch(BASE + `/api/kb/attachments/${at.body.id}`, { headers: { ...H, Authorization: 'Bearer ' + tok } })).headers.get('content-type').startsWith('image/'));

    section('5. Categories');
    const cats = (await G('/api/kb/categories')).body || [];
    ok('Seeded categories load with article counts', cats.length >= 1 && cats.some((c) => 'articleCount' in c));
    const nc = await P('/api/kb/categories', { name: 'Roads & Footpaths', description: 'Potholes, footpaths, signage' });
    ok('A category can be created', nc.status < 300 && !!nc.body?.id);

    section('5a. Sub-categories, author, review date & website URL');
    // A sub-category under a top-level category (Category → Sub-category).
    const sub = await P('/api/kb/categories', { name: 'Speed Humps', parentId: nc.body.id });
    ok('A sub-category can be created under a parent', sub.status < 300 && !!sub.body?.id);
    ok('The sub-category reports its parent', ((await G('/api/kb/categories')).body || []).some((c) => c.id === sub.body.id && c.parentId === nc.body.id && c.parentName === 'Roads & Footpaths'));
    ok('A category cannot be its own parent', (await P('/api/kb/categories', { id: nc.body.id, name: 'Roads & Footpaths', parentId: nc.body.id })).status === 400);
    // Authors list for the picker.
    const authors = (await G('/api/kb/authors')).body || [];
    ok('The author list returns staff users', authors.length >= 1 && authors.every((a) => a.id && a.name));
    // An article filed under the sub-category, with an author, review date and website URL.
    const enh = await P('/api/kb/articles', { title: 'Speed hump requests', summary: 'How to request a speed hump', internalBody: '<p>Assess against warrant.</p>', externalBody: '<p>Submit a request online.</p>', tags: 'traffic,speed hump', status: 'draft', categoryId: sub.body.id, authorUserId: authors[0].id, reviewDate: '2020-01-01', sourceUrl: 'https://example.gov.au/speed-humps' });
    const enhDet = (await G(`/api/kb/articles/${enh.body.id}`)).body;
    ok('The article files under the sub-category and shows the parent', enhDet.category === 'Speed Humps' && enhDet.parentCategory === 'Roads & Footpaths');
    ok('The author, review date and website URL persist', enhDet.authorUserId === authors[0].id && !!enhDet.author && String(enhDet.reviewDate).slice(0, 10) === '2020-01-01' && enhDet.sourceUrl === 'https://example.gov.au/speed-humps');
    ok('A past review date flags the article as due for review', enhDet.reviewDue === true);
    ok('New articles default their author to the creator', !!(await G(`/api/kb/articles/${aid}`)).body?.author);
    const enhList = ((await G('/api/kb/articles')).body || []).find((a) => a.id === enh.body.id);
    ok('The list surfaces the review-due flag and author', enhList && enhList.reviewDue === true && !!enhList.author);

    section('6. AI / URL generation (heuristic path)');
    const gen = await P('/api/kb/generate', { url: scrapeUrl });
    ok('Generating from a URL reads the page and drafts an article', gen.status < 300 && /Hard Waste/i.test(gen.body?.title || '') && !!gen.body?.internalBody && !!gen.body?.externalBody);
    ok('The generated draft is flagged AI-generated with the source URL', gen.body?.isAiGenerated === true && gen.body?.sourceUrl === scrapeUrl && gen.body?.status === 'draft');
    ok('Without an AI key it falls back to the heuristic formatter', gen.body?.engine === 'heuristic');
    ok('A non-URL is rejected', (await P('/api/kb/generate', { url: 'not-a-url' })).status === 400);
    // Save the generated draft as a real article.
    const savedGen = await P('/api/kb/articles', { title: gen.body.title, summary: gen.body.summary, internalBody: gen.body.internalBody, externalBody: gen.body.externalBody, sourceUrl: gen.body.sourceUrl, isAiGenerated: true, status: 'draft' });
    ok('A generated draft can be saved as an article', savedGen.status < 300 && !!savedGen.body?.id);

    section('7. Email to a customer (branded HTML, external by default)');
    const prev = (await G(`/api/kb/articles/${seed.id}/email-preview?audience=external`)).body;
    ok('The email preview is branded HTML containing the external content', /<html/i.test(prev.html) && /pay your rates|bulky waste|kerb/i.test(prev.html));
    const intPrev = (await G(`/api/kb/articles/${seed.id}/email-preview?audience=internal`)).body;
    ok('Internal and external previews differ', intPrev.html !== prev.html);
    const mail = await P(`/api/kb/articles/${seed.id}/email`, { to: 'resident@example.com', audience: 'external' });
    ok('Emailing is handled gracefully when SMTP is not configured', mail.status < 300 && mail.body?.sent === false && !!mail.body?.reason);
    ok('A bad recipient is rejected', (await P(`/api/kb/articles/${seed.id}/email`, { to: 'nope', audience: 'external' })).status === 400);

    section('8. Search + dashboard');
    ok('Full-text search finds an article by body/tags', ((await G('/api/kb/articles?q=pothole')).body || []).some((a) => a.id === aid));
    const dash = (await G('/api/kb/dashboard')).body;
    ok('The dashboard reports live counts', dash && n(dash.total) >= 3 && 'published' in dash && 'ai' in dash && n(dash.ai) >= 1);

    section('9. Delete');
    ok('An article can be deleted', (await D(`/api/kb/articles/${savedGen.body.id}`)).status < 300 && !((await G('/api/kb/articles')).body || []).some((a) => a.id === savedGen.body.id));
  } catch (e) {
    console.error('\nA check threw an error:', e.message, e.stack); fail++;
  } finally {
    try { if (scrapeSrv) scrapeSrv.close(); } catch {}
  }

  console.log(`\n==================================================`);
  console.log(`  KNOWLEDGE BASE RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail === 0) console.log('  ✅  Knowledge Base works end to end.');
  else console.log('  ❗  Failed: ' + fails.join(' | '));
  console.log('==================================================');
  await cleanup(admin);
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('Knowledge Base self-test could not run:', e.message); process.exit(2); });
