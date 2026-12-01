/* =============================================================================
 * LGERP self-test, WHAT CHARACTER SET A COUNCIL'S EXPORT IS ACTUALLY IN.
 *
 * ============================== WHY THIS EXISTS ==============================
 *
 * Every import screen in this product used to read its file with `file.text()`
 * or `FileReader.readAsText()`. Both decode as UTF-8, unconditionally, and both
 * substitute U+FFFD for anything that is not valid UTF-8 rather than failing.
 *
 * Almost no council export is UTF-8. Authority, Civica, TechnologyOne, Pathway,
 * twenty years of Access databases and Excel "Save as CSV" on an Australian
 * Windows desktop all write Windows-1252. Decoded as UTF-8:
 *
 *     Smith’s Farm, Café          became     Smith<?>s Farm, Caf<?>
 *     Ó Briain                    became     <?> Briain
 *     Ratepayer – final notice    became     Ratepayer <?> final notice
 *
 * The council's names, addresses, document titles and filing categories came
 * across corrupted, permanently, with nothing on any screen saying so — and a
 * migration is loaded once. It is found later by the ratepayer whose name is
 * wrong on their notice.
 *
 * `apps/web/src/csv-encoding.mjs` decides the character set instead of assuming
 * one. This suite loads THAT EXACT MODULE — which is why it is plain JavaScript
 * rather than TypeScript — and tests its decision table against real byte
 * sequences, then checks statically that every screen which opens a file goes
 * through it. A decoder nobody routes through is not a fix.
 *
 * Usage:  node db/encodingtest.js       (no database, no server)
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const MODULE = path.join(ROOT, 'apps/web/src/csv-encoding.mjs');
const WEB = path.join(ROOT, 'apps/web/src');

let pass = 0, fail = 0; const fails = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓  ' + name + (detail ? '   ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  ✗  ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }

/* Real bytes, written out rather than produced by a helper, because a helper
   that builds the test input with the same assumption as the code under test
   proves nothing. These are the bytes a Windows machine actually writes. */
const cp1252 = (s) => Buffer.from(s, 'latin1');      // close enough for the 0xA0-0xFF range
const BYTES = {
  // "Property of Smith’s Farm, Café" — 0x92 is the Windows-1252 right single
  // quote, 0xE9 is é. Neither is valid UTF-8 on its own.
  cp1252Smart: Buffer.from([
    0x50, 0x72, 0x6f, 0x70, 0x65, 0x72, 0x74, 0x79, 0x20, 0x6f, 0x66, 0x20,
    0x53, 0x6d, 0x69, 0x74, 0x68, 0x92, 0x73, 0x20, 0x46, 0x61, 0x72, 0x6d, 0x2c, 0x20,
    0x43, 0x61, 0x66, 0xe9]),
  utf8: Buffer.from('Property of Smith’s Farm, Café', 'utf8'),
  utf8Bom: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('File Path,Record Number\n', 'utf8')]),
  utf16le: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('File Path,Record Number\n', 'utf16le')]),
  utf16be: Buffer.concat([Buffer.from([0xfe, 0xff]),
    Buffer.from(Buffer.from('File Path,Record Number\n', 'utf16le')).swap16()]),
  ascii: Buffer.from('File Path,Record Number\nscans/a.pdf,P100001\n', 'ascii'),
};

(async () => {
  ok('The encoding module is where the import screens expect it', fs.existsSync(MODULE));
  if (!fs.existsSync(MODULE)) { console.log('\n  ENCODING RESULT:  0 passed,  1 failed'); process.exit(1); }
  const { decodeCsvBytes, encodingNotice } = await import(pathToFileURL(MODULE).href);

  section('1. The decision table, against bytes a council actually sends');
  const w = decodeCsvBytes(BYTES.cp1252Smart);
  ok('A Windows-1252 export is read as Windows-1252, not mangled into replacement characters',
    w.encoding === 'windows-1252' && w.text === 'Property of Smith’s Farm, Café',
    JSON.stringify(w.text));
  ok('…and it is reported as a GUESS, because that one is an inference rather than a signature',
    w.guessed === true && /Windows-1252/.test(w.label));
  ok('…and the sentence a person is shown names the character set and says what to check',
    /not UTF-8/.test(encodingNotice(w) || '') && /accents or apostrophes/.test(encodingNotice(w) || ''),
    (encodingNotice(w) || '').slice(0, 80));

  const u = decodeCsvBytes(BYTES.utf8);
  ok('A UTF-8 export is read as UTF-8 and is byte-for-byte the same text',
    u.encoding === 'utf-8' && u.text === 'Property of Smith’s Farm, Café' && u.guessed === false);

  const ub = decodeCsvBytes(BYTES.utf8Bom);
  ok('Excel\'s "CSV UTF-8" byte-order mark is recognised rather than guessed at',
    ub.encoding === 'utf-8-bom' && ub.guessed === false && ub.text.endsWith('File Path,Record Number\n'));
  /* The BOM is deliberately LEFT ON here: csv.ts strips it, and stripping it in
     two places is how one of them quietly stops being true. */
  /* TextDecoder consumes the mark, which is what we want: the text that reaches
     the parser starts at the first real character. csv.ts still strips one, and
     that stays — it is the defence for a file that reaches the server by some
     other road, and this asserts it is still there rather than quietly relying
     on this one. */
  ok('…and the mark itself does not survive into the text the parser is handed',
    ub.text.charCodeAt(0) !== 0xfeff && ub.text.startsWith('File Path'),
    JSON.stringify(ub.text.slice(0, 12)));
  ok('…while the server-side strip stays in place for a file that arrives another way',
    /charCodeAt\(0\) === 0xfeff/.test(fs.readFileSync(path.join(ROOT, 'apps/api/src/migration/csv.ts'), 'utf8')));

  const l16 = decodeCsvBytes(BYTES.utf16le);
  ok('Excel\'s "Unicode Text" (UTF-16, little-endian) is read, not treated as binary noise',
    l16.encoding === 'utf-16le' && l16.text === 'File Path,Record Number\n', JSON.stringify(l16.text));
  const b16 = decodeCsvBytes(BYTES.utf16be);
  ok('…and so is big-endian UTF-16',
    b16.encoding === 'utf-16be' && b16.text === 'File Path,Record Number\n', JSON.stringify(b16.text));

  const a = decodeCsvBytes(BYTES.ascii);
  ok('A plain ASCII file is read as UTF-8 and nothing is claimed about it',
    a.encoding === 'utf-8' && a.guessed === false && encodingNotice(a) === null);

  ok('An empty file does not throw', decodeCsvBytes(Buffer.alloc(0)).text === '');
  ok('A Uint8Array and an ArrayBuffer are both accepted, because a browser hands over the latter',
    decodeCsvBytes(new Uint8Array(BYTES.ascii)).text === decodeCsvBytes(
      BYTES.ascii.buffer.slice(BYTES.ascii.byteOffset, BYTES.ascii.byteOffset + BYTES.ascii.byteLength)).text);

  section('2. The thing that actually broke: UTF-8 decoding of a 1252 file');
  /* Asserted directly rather than taken on trust, because the whole fix exists
     because of this behaviour and a reader should be able to see it. */
  const naive = new TextDecoder('utf-8').decode(BYTES.cp1252Smart);
  ok('Decoding those same bytes as UTF-8 — what every screen used to do — loses both characters',
    naive.includes('�') && !naive.includes('é') && !naive.includes('’'),
    JSON.stringify(naive));
  ok('…and the module does not repeat it', !w.text.includes('�'));

  section('3. Every screen that opens a file goes through it');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const f = path.join(d, e.name);
    if (e.isDirectory()) return walk(f);
    return /\.(tsx|ts)$/.test(e.name) ? [f] : [];
  });
  /* Comments stripped first, because the comments that explain this fix QUOTE
     the thing it replaced ("NOT f.text(), which decodes as UTF-8") and a scan
     that reads them reports the explanation as the offence. */
  const { codeKeepingLines } = require('./stripcomments.js');
  const offenders = [];
  for (const f of walk(WEB)) {
    const src = codeKeepingLines(fs.readFileSync(f, 'utf8'));
    // A file picker's own read: `await f.text()` on a File, or readAsText.
    for (const m of src.matchAll(/(\w+)\.text\(\)|readAsText\s*\(/g)) {
      const name = m[1] || '';
      // `response.text()` on a fetch is not a file read and is not in scope.
      if (/^(r|res|resp|response|reply)$/i.test(name)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      offenders.push(`${path.relative(ROOT, f)}:${line}  ${m[0]}`);
    }
  }
  ok('No import screen reads a picked file as UTF-8 by assumption any more',
    offenders.length === 0,
    offenders.length ? `${offenders.length} site(s):\n       ${offenders.join('\n       ')}\n       `
      + 'Use readCsvFile from csv-encoding.mjs, which decides the character set and says what it decided.' : '');

  const users = walk(WEB).filter((f) => /from '\.\/csv-encoding\.mjs'/.test(fs.readFileSync(f, 'utf8')));
  ok('…and the screens that open one all import the decoder',
    users.length >= 8, users.map((f) => path.basename(f)).join(', '));
  /* A scan that matches nothing passes for the wrong reason, so it is proved
     against a line written here rather than trusted. */
  ok('The scan still recognises the pattern it is looking for, so an empty result means something',
    /(\w+)\.text\(\)/.test('const t = await f.text();') && /readAsText\s*\(/.test('reader.readAsText(f);'));

  /* The five screens that open a council's DATA file say what character set it
     turned out to be. The three that open a template or a procedure document do
     not, because nothing is being loaded into a register and a banner on every
     file pick would be noise — they go through the decoder for the decoding,
     which is the part that matters there. */
  const DATA_SCREENS = ['MigrationWizard.tsx', 'ImportExportWizard.tsx', 'ImportTitles.tsx', 'RatesImport.tsx', 'AuthorityLoad.tsx'];
  const quiet = DATA_SCREENS.filter((n) => !/encodingNotice\(/.test(
    fs.readFileSync(path.join(WEB, n), 'utf8')));
  ok('…and every screen that loads a council DATA file shows what it decided rather than deciding quietly',
    quiet.length === 0, quiet.join(', '));

  console.log(`\n  ENCODING RESULT:  ${pass} passed,  ${fail} failed`);
  if (fail) { console.log('  ❗  Failed: ' + fails.join(' | ')); process.exit(1); }
  console.log('  ✅  A council\'s export is read in the character set it was written in.');
  process.exit(0);
})().catch((e) => { console.error('Encoding self-test could not run:', e.stack || e.message); process.exit(2); });
