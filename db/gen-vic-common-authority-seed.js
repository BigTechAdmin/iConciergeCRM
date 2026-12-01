#!/usr/bin/env node
/* =============================================================================
 * gen-vic-common-authority-seed.js: the Victorian authority for records of
 * common administrative functions, from the file Public Record Office Victoria
 * publishes, into a shipped seed.
 *
 *   node db/gen-vic-common-authority-seed.js           regenerate db/seed/0181_...sql
 *   node db/gen-vic-common-authority-seed.js --check   regenerate in memory and compare;
 *                                                      exit 1 if the committed seed differs
 *
 * Build Specification BTC-SPEC-CRM-001, CRM-12. The source is Public Record
 * Office Victoria's "General Retention and Disposal Authority for Records of
 * Common Administrative Functions, PROS 07/01", in its spreadsheet form as PROV
 * publishes it (file 0701var10.xlsx, supplied by Gloria Jean on 3 November 2026,
 * kept as db/authorities/PROS_07-01_VAR10.xlsx). The sheet's own tab is named
 * "PROS 07-01 VAR 6"; the file name is PROV's. The sheet is staged beside it as
 * CSV, cell for cell, and this reads the CSV.
 *
 * It TRANSCRIBES, by the same rules as db/gen-vic-authority-seed.js (PROS 09/05),
 * with four more that this file needs. Nobody typed a period:
 *
 *   1. A row with no custody text, no disposal action and no trigger, with
 *      entries beneath it, is a HEADING. Its parent is its number with the last
 *      part taken off.
 *   2. "Destroy" with years and a trigger the file names ("action completed",
 *      "superseded") is a destroy class with one trigger leg.
 *   3. "Destroy" whose trigger is "See authorised action" has its event only in
 *      the authorised disposal action sentence, and is stored as REQUIRING
 *      REVIEW with the sentence verbatim.
 *   4. "Retain as State archives" (the file spells it three ways) is required as
 *      a State archive.
 *   5. A class with a sentence but no disposal action is kept by the council and
 *      requires review.
 *   6. Non-breaking spaces and the publisher's emphasis tags are removed; nothing
 *      else is changed.
 *   And for this file:
 *   7. THE NUMBER THE SPREADSHEET ATE. PROV's sheet stores most numbers as
 *      numbers, so an activity numbered 7.10 is held as 7.1, the same as the real
 *      7.1. Where the entries straight beneath a row are numbered 7.10.x, the row
 *      is 7.10. Any number still repeated after that stops the generator.
 *   8. A row with no disposal action and nothing beneath it is a POINTER, not a
 *      class. Most say "This function has been replaced" or "This activity has
 *      been replaced" (PROV has moved them to PROS 25/06 for financial
 *      management, PROS 24/03 for human resources, PROS 26/04 for Cabinet); two
 *      say "Use COMMUNITY RELATIONS..." or "use EQUIPMENT & STORES...". They are
 *      kept with PROV's words verbatim, but switched off: nothing can be
 *      sentenced to them.
 *   9. "Transfer to new owner" (deeds for property the council sells) is a
 *      transfer, and requires review: the event is in words.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'authorities', 'PROS_07-01_VAR10.csv');
const OUT = path.join(__dirname, 'seed', '0181_vic_common_administrative_disposal_authority.sql');
const NUMBER = 'PROS 07/01';

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const clean = (s) => String(s || '').replace(/<\/?(em|strong|b|i|u|br)\s*\/?>/gi, '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').trim();
const sql = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : `'${String(v).replace(/'/g, "''")}'`);
const TRIGGERS = { 'action completed': 'action_completed', superseded: 'DateSuperseded' };

const ARCHIVE = /^retain as state archives(, transfer to prov)?$/i;
const REPLACED = /^This (function|activity) has been replaced\b/;

function build() {
  const rows = parseCsv(fs.readFileSync(SRC, 'utf8')).filter((r) => r.some((c) => String(c).trim() !== ''));
  const head = rows.shift();
  const want = ['NUMBER', 'TERMS', 'DESCRIPTION', 'CUSTODY', 'DISPOSAL ACTION', 'RETENTION YEARS', 'RETENTION MONTHS', 'RETENTION TRIGGER'];
  if (want.some((h, i) => String(head[i] || '').trim() !== h)) throw new Error(`The authority file's columns are not the published ones: ${head.join(', ')}`);
  // Rule 7: restore the trailing zero the spreadsheet dropped.
  const nums = rows.map((r) => String(r[0] || '').trim());
  for (let i = 0; i < nums.length - 1; i++) {
    const next = nums[i + 1];
    if (nums[i] && next.startsWith(nums[i] + '0.')) nums[i] = nums[i] + '0';
  }
  const seen = new Set();
  for (const n of nums) { if (!n) continue; if (seen.has(n)) throw new Error(`Class ${n} appears twice in the authority file.`); seen.add(n); }
  const classes = []; const legs = [];
  const parents = new Set(nums.filter((n) => n.includes('.')).map((n) => n.slice(0, n.lastIndexOf('.'))));
  rows.forEach((r, i) => {
    const [, terms, desc, custody, action, years, months, trigger] = r.map((c) => String(c ?? ''));
    const no = nums[i]; if (!no) return;
    const parent = no.includes('.') ? no.slice(0, no.lastIndexOf('.')) : null;
    const note = clean(custody) || null;
    const act = action.trim(); const trig = trigger.trim();
    const description = clean(desc) || null;
    const title = (description || clean(terms)).split(/(?<=[.:;])\s/)[0].slice(0, 160).replace(/[.:;,\s]+$/, '');
    const base = { class_no: no, parent_class_no: parent, function_name: clean(terms) || null, description, retention_note: note, is_active: true };
    if (!act && !note && !trig && REPLACED.test(description || '') && parents.has(no)) throw new Error(`Class ${no} is marked replaced but still has entries beneath it.`);
    if (!act && !note && !trig && !parents.has(no)) {
      classes.push({ ...base, title: clean(terms) || no, retention_note: description, disposal_action: 'retain_in_agency', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0, is_active: false });
      return;
    }
    if (!act && !note && !trig && parents.has(no)) {
      classes.push({ ...base, title: clean(terms) || no, disposal_action: 'retain_in_agency', is_heading: true, requires_review: false, retention_years: null, trigger_code: 'never', retain_style: null });
      return;
    }
    if (act === 'Destroy' && years.trim() !== '' && TRIGGERS[trig.toLowerCase()]) {
      const y = Number(years), m = Number(months || 0), code = TRIGGERS[trig.toLowerCase()];
      if (!Number.isInteger(y) || !Number.isInteger(m)) throw new Error(`Class ${no}: retention "${years}" years "${months}" months is not a whole number.`);
      classes.push({ ...base, title, disposal_action: 'destroy', is_heading: false, requires_review: false, retention_years: y, trigger_code: code, retain_style: 0 });
      legs.push({ class_no: no, seq: 1, action: 'destroy', years: y, months: m, trigger_field: code });
      return;
    }
    if (act === 'Destroy') { classes.push({ ...base, title, disposal_action: 'destroy', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0 }); return; }
    if (ARCHIVE.test(act)) { classes.push({ ...base, title, disposal_action: 'required_as_state_archive', is_heading: false, requires_review: false, retention_years: null, trigger_code: 'never', retain_style: 1 }); return; }
    if (act === 'Transfer to new owner') { classes.push({ ...base, title, disposal_action: 'transfer', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0 }); return; }
    if (!act && note) { classes.push({ ...base, title, disposal_action: 'retain_in_agency', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0 }); return; }
    throw new Error(`Class ${no}: disposal action "${act}" is not one the authority uses.`);
  });

  const out = [];
  out.push('-- =============================================================================');
  out.push('-- 0181  VIC: GENERAL RETENTION AND DISPOSAL AUTHORITY FOR RECORDS OF COMMON');
  out.push('--       ADMINISTRATIVE FUNCTIONS (PROS 07/01), PUBLIC RECORD OFFICE VICTORIA');
  out.push('--');
  out.push('-- GENERATED by db/gen-vic-common-authority-seed.js from');
  out.push('-- db/authorities/PROS_07-01_VAR10.csv. Do not edit by hand: change the');
  out.push('-- source or the generator and regenerate. `--check` proves this file matches.');
  out.push('--');
  out.push(`-- ${classes.length} rows: ${classes.filter((c) => c.is_heading).length} headings, ${classes.filter((c) => !c.is_heading && c.is_active).length} classes, ${classes.filter((c) => !c.is_active).length} pointers elsewhere (kept, switched off),`);
  out.push(`-- ${legs.length} trigger legs, ${classes.filter((c) => c.requires_review && c.is_active).length} classes an officer sentences.`);
  out.push('--');
  out.push('-- In force only for a council whose state is VIC: disposal.apply_jurisdiction()');
  out.push('-- (migration 0341) decides, at the end of this file and whenever Council Details');
  out.push('-- changes the council\'s state.');
  out.push('-- =============================================================================');
  out.push('');
  out.push(`INSERT INTO disposal.authority
  (number, title, issuer, kind, status, class_load_state, class_source, classes_loaded_at,
   is_shipped, note, jurisdiction, schedule_source_file)
VALUES
  (${sql(NUMBER)}, 'General Retention and Disposal Authority for Records of Common Administrative Functions', 'Public Record Office Victoria',
   'general', 'draft', 'loaded', 'Shipped with iConciergeCRM, transcribed from db/authorities/PROS_07-01_VAR10.csv', now(), true,
   'PROS 07/01, from PROV''s file 0701var10.xlsx. Used with PROS 09/05 for a council''s own functions. PROV has moved financial management, contracting out, equipment and stores and fleet to PROS 25/06, and personnel, industrial relations, OH&S and staff development to PROS 24/03: those entries are kept with PROV''s pointer and switched off. Classes whose event is stated only in words are marked for an officer to sentence.',
   'VIC', 'PROS_07-01_VAR10.xlsx')
ON CONFLICT (upper(number)) DO NOTHING;`);
  out.push('');
  out.push('CREATE TEMP TABLE _vic_ca_class (class_no text, parent_class_no text, title text, description text, retention_note text, disposal_action text, requires_review boolean, is_heading boolean, retention_years integer, trigger_code text, retain_style integer, function_name text, is_active boolean) ON COMMIT DROP;');
  out.push('INSERT INTO _vic_ca_class VALUES');
  out.push(classes.map((c) => `  (${[c.class_no, c.parent_class_no, c.title, c.description, c.retention_note, c.disposal_action, c.requires_review, c.is_heading, c.retention_years, c.trigger_code, c.retain_style, c.function_name, c.is_active].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class
  (authority_id, class_no, parent_class_no, title, description, retention_note, disposal_action, requires_review,
   is_heading, use_earliest, retention_years, trigger_code, retain_style, function_name, source_publisher, is_shipped, council_edited, is_active)
SELECT a.id, s.class_no, s.parent_class_no, s.title, s.description, s.retention_note, s.disposal_action, s.requires_review,
       s.is_heading, false, s.retention_years, s.trigger_code, s.retain_style, s.function_name, 'Public Record Office Victoria', true, false, s.is_active
  FROM _vic_ca_class s JOIN disposal.authority a ON upper(a.number) = upper(${sql(NUMBER)})
ON CONFLICT (authority_id, upper(class_no)) DO UPDATE SET
  parent_class_no = EXCLUDED.parent_class_no, title = EXCLUDED.title, description = EXCLUDED.description,
  retention_note = EXCLUDED.retention_note, disposal_action = EXCLUDED.disposal_action, requires_review = EXCLUDED.requires_review,
  is_heading = EXCLUDED.is_heading, retention_years = EXCLUDED.retention_years, trigger_code = EXCLUDED.trigger_code,
  retain_style = EXCLUDED.retain_style, function_name = EXCLUDED.function_name, is_active = EXCLUDED.is_active
 WHERE NOT disposal.class.council_edited;`);
  out.push('');
  out.push('CREATE TEMP TABLE _vic_ca_trigger (class_no text, seq integer, action text, years integer, months integer, trigger_field text) ON COMMIT DROP;');
  out.push('INSERT INTO _vic_ca_trigger VALUES');
  out.push(legs.map((t) => `  (${[t.class_no, t.seq, t.action, t.years, t.months, t.trigger_field].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)
SELECT c.id, t.seq, t.action, t.years, t.months, t.trigger_field, NULL, 'NoRounding'
  FROM _vic_ca_trigger t
  JOIN disposal.authority a ON upper(a.number) = upper(${sql(NUMBER)})
  JOIN disposal.class c ON c.authority_id = a.id AND upper(c.class_no) = upper(t.class_no)
 WHERE NOT c.council_edited
ON CONFLICT (class_id, seq) DO UPDATE SET action = EXCLUDED.action, years = EXCLUDED.years, months = EXCLUDED.months, trigger_field = EXCLUDED.trigger_field;`);
  out.push('');
  out.push('SELECT * FROM disposal.apply_jurisdiction();');
  out.push('');
  return out.join('\n');
}

const text = build();
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error(`${path.basename(OUT)} does not match its source. Run: node db/gen-vic-common-authority-seed.js`); process.exit(1); }
  console.log(`${path.basename(OUT)} matches db/authorities/PROS_07-01_VAR10.csv.`);
} else {
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}.`);
}
