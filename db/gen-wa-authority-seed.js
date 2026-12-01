#!/usr/bin/env node
/* =============================================================================
 * gen-wa-authority-seed.js: the WA local government disposal authority, from
 * the file the State Records Office publishes, into a shipped seed.
 *
 *   node db/gen-wa-authority-seed.js           regenerate db/seed/0171_...sql
 *   node db/gen-wa-authority-seed.js --check   regenerate in memory and compare;
 *                                              exit 1 if the committed seed differs
 *
 * Requirements list v0.1, WP18.09 and WP18.05. The source is the State Records
 * Office of Western Australia's "General Retention and Disposal Authority for
 * Local Government Information, DA 2023-005", as published in its spreadsheet
 * form (db/authorities/WA_DA2023-005_GRDALG.xlsx). The sheet is staged beside
 * it as CSV, cell for cell, and this reads the CSV.
 *
 * It TRANSCRIBES, as db/gen-authority-seed.js does for the NSW authorities.
 * Nobody typed a retention period. The rules, each one a property of the file:
 *
 *   1. A row with no custody text, no disposal action and no trigger, and with
 *      entries beneath it, is a HEADING (a function or a sub-function), which is
 *      the same definition seed 0107 holds every shipped authority to. Its
 *      parent is its number with the last part taken off. A row like that with
 *      nothing beneath it (99, Registers: "retain in accordance with the subject
 *      matter") is a class an officer sentences by hand, under rule 5.
 *   2. "Destroy" with years in the RETENTION YEARS column is a destroy class
 *      with one trigger leg: the years, the months, and the trigger the file
 *      names ("action completed", or "superseded").
 *   3. "Destroy" whose trigger is "See authorised action" has no period in the
 *      columns, only in the custody sentence ("7 years after child turns 18",
 *      "until business use ceases"). Those are stored as REQUIRING REVIEW, with
 *      the sentence verbatim: an officer reads it and sentences the record by
 *      hand. Turning the sentence into a date is interpretation, and a wrong
 *      one is an unlawful destruction.
 *   4. "Archive" is required as a State archive. "Retain" ("Retain in
 *      organisation") is retained permanently by the council.
 *   5. A class with custody text but no disposal action ("Return to applicant
 *      when finalised", "Deposit with the State Librarian") is kept by the
 *      council and requires review, with the sentence verbatim.
 *   6. The descriptions carry a few HTML emphasis tags and non-breaking spaces
 *      from the publisher's system. Those are removed; nothing else is changed.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'authorities', 'WA_DA2023-005_GRDALG.csv');
const OUT = path.join(__dirname, 'seed', '0171_wa_local_government_disposal_authority.sql');
const NUMBER = 'DA 2023-005';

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

function build() {
  const rows = parseCsv(fs.readFileSync(SRC, 'utf8'));
  const head = rows.shift();
  const want = ['NUMBER', 'TERMS', 'DESCRIPTION', 'CUSTODY', 'DISPOSAL ACTION', 'RETENTION YEARS', 'RETENTION MONTHS', 'RETENTION TRIGGER'];
  if (want.some((h, i) => String(head[i] || '').trim() !== h)) throw new Error(`The authority file's columns are not the published ones: ${head.join(', ')}`);
  const classes = []; const legs = [];
  const parents = new Set(rows.map((r) => String(r[0] || '').trim()).filter((n) => n.includes('.')).map((n) => n.slice(0, n.lastIndexOf('.'))));
  for (const r of rows) {
    const [num, terms, desc, custody, action, years, months, trigger] = r.map((c) => String(c ?? ''));
    const no = num.trim(); if (!no) continue;
    const parent = no.includes('.') ? no.slice(0, no.lastIndexOf('.')) : null;
    const note = clean(custody) || null;
    const act = action.trim(); const trig = trigger.trim();
    const description = clean(desc) || null;
    const title = (description || clean(terms)).split(/(?<=[.:;])\s/)[0].slice(0, 160).replace(/[.:;,\s]+$/, '');
    const base = { class_no: no, parent_class_no: parent, function_name: clean(terms) || null, description, retention_note: note };
    if (!act && !note && !trig && parents.has(no)) {
      classes.push({ ...base, title: clean(terms) || no, disposal_action: 'retain_in_agency', is_heading: true, requires_review: false, retention_years: null, trigger_code: 'never', retain_style: null });
      continue;
    }
    if (act === 'Destroy' && years.trim() !== '' && TRIGGERS[trig.toLowerCase()]) {
      const y = Number(years), m = Number(months || 0), code = TRIGGERS[trig.toLowerCase()];
      if (!Number.isInteger(y) || !Number.isInteger(m)) throw new Error(`Class ${no}: retention "${years}" years "${months}" months is not a whole number.`);
      classes.push({ ...base, title, disposal_action: 'destroy', is_heading: false, requires_review: false, retention_years: y, trigger_code: code, retain_style: 0 });
      legs.push({ class_no: no, seq: 1, action: 'destroy', years: y, months: m, trigger_field: code });
      continue;
    }
    if (act === 'Destroy') { classes.push({ ...base, title, disposal_action: 'destroy', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0 }); continue; }
    if (act === 'Archive') { classes.push({ ...base, title, disposal_action: 'required_as_state_archive', is_heading: false, requires_review: false, retention_years: null, trigger_code: 'never', retain_style: 1 }); continue; }
    if (act === 'Retain') { classes.push({ ...base, title, disposal_action: 'retain_permanently', is_heading: false, requires_review: false, retention_years: null, trigger_code: 'never', retain_style: 0 }); continue; }
    if (!act) { classes.push({ ...base, title, disposal_action: 'retain_in_agency', is_heading: false, requires_review: true, retention_years: null, trigger_code: 'never', retain_style: 0 }); continue; }
    throw new Error(`Class ${no}: disposal action "${act}" is not one the authority uses.`);
  }

  const out = [];
  out.push('-- =============================================================================');
  out.push('-- 0171  WA: GENERAL RETENTION AND DISPOSAL AUTHORITY FOR LOCAL GOVERNMENT');
  out.push('--       INFORMATION (DA 2023-005), STATE RECORDS OFFICE OF WESTERN AUSTRALIA');
  out.push('--');
  out.push('-- GENERATED by db/gen-wa-authority-seed.js from');
  out.push('-- db/authorities/WA_DA2023-005_GRDALG.csv. Do not edit by hand: change the');
  out.push('-- source or the generator and regenerate. `--check` proves this file matches.');
  out.push('--');
  out.push(`-- ${classes.length} rows: ${classes.filter((c) => c.is_heading).length} headings, ${classes.filter((c) => !c.is_heading).length} classes, ${legs.length} trigger legs,`);
  out.push(`-- ${classes.filter((c) => c.requires_review).length} classes whose period is in the custody sentence and are sentenced by an officer.`);
  out.push('--');
  out.push('-- In force only for a council whose state is WA: disposal.apply_jurisdiction()');
  out.push('-- (migration 0341) decides, at the end of this file and whenever Council Details');
  out.push('-- changes the council\'s state.');
  out.push('-- =============================================================================');
  out.push('');
  out.push(`INSERT INTO disposal.authority
  (number, title, issuer, kind, status, class_load_state, class_source, classes_loaded_at,
   is_shipped, note, jurisdiction, schedule_source_file)
VALUES
  (${sql(NUMBER)}, 'General Retention and Disposal Authority for Local Government Information', 'State Records Office of Western Australia',
   'general', 'draft', 'loaded', 'Shipped with LGERP, transcribed from db/authorities/WA_DA2023-005_GRDALG.csv', now(), true,
   'Replaces the General Disposal Authority for Local Government Records (DA 2015-001). Published by the State Records Office of Western Australia as a PDF and a spreadsheet; this is the spreadsheet, transcribed. Classes whose period is stated only in words are marked for an officer to sentence.',
   'WA', 'WA_DA2023-005_GRDALG.xlsx')
ON CONFLICT (upper(number)) DO NOTHING;`);
  out.push('');
  out.push('CREATE TEMP TABLE _wa_class (class_no text, parent_class_no text, title text, description text, retention_note text, disposal_action text, requires_review boolean, is_heading boolean, retention_years integer, trigger_code text, retain_style integer, function_name text) ON COMMIT DROP;');
  out.push('INSERT INTO _wa_class VALUES');
  out.push(classes.map((c) => `  (${[c.class_no, c.parent_class_no, c.title, c.description, c.retention_note, c.disposal_action, c.requires_review, c.is_heading, c.retention_years, c.trigger_code, c.retain_style, c.function_name].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class
  (authority_id, class_no, parent_class_no, title, description, retention_note, disposal_action, requires_review,
   is_heading, use_earliest, retention_years, trigger_code, retain_style, function_name, source_publisher, is_shipped, council_edited, is_active)
SELECT a.id, s.class_no, s.parent_class_no, s.title, s.description, s.retention_note, s.disposal_action, s.requires_review,
       s.is_heading, false, s.retention_years, s.trigger_code, s.retain_style, s.function_name, 'State Records Office of Western Australia', true, false, true
  FROM _wa_class s JOIN disposal.authority a ON upper(a.number) = upper(${sql(NUMBER)})
ON CONFLICT (authority_id, upper(class_no)) DO UPDATE SET
  parent_class_no = EXCLUDED.parent_class_no, title = EXCLUDED.title, description = EXCLUDED.description,
  retention_note = EXCLUDED.retention_note, disposal_action = EXCLUDED.disposal_action, requires_review = EXCLUDED.requires_review,
  is_heading = EXCLUDED.is_heading, retention_years = EXCLUDED.retention_years, trigger_code = EXCLUDED.trigger_code,
  retain_style = EXCLUDED.retain_style, function_name = EXCLUDED.function_name
 WHERE NOT disposal.class.council_edited;`);
  out.push('');
  out.push('CREATE TEMP TABLE _wa_trigger (class_no text, seq integer, action text, years integer, months integer, trigger_field text) ON COMMIT DROP;');
  out.push('INSERT INTO _wa_trigger VALUES');
  out.push(legs.map((t) => `  (${[t.class_no, t.seq, t.action, t.years, t.months, t.trigger_field].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)
SELECT c.id, t.seq, t.action, t.years, t.months, t.trigger_field, NULL, 'NoRounding'
  FROM _wa_trigger t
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
  if (have !== text) { console.error(`${path.basename(OUT)} does not match its source. Run: node db/gen-wa-authority-seed.js`); process.exit(1); }
  console.log(`${path.basename(OUT)} matches db/authorities/WA_DA2023-005_GRDALG.csv.`);
} else {
  fs.writeFileSync(OUT, text);
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}.`);
}
