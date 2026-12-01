#!/usr/bin/env node
/* =============================================================================
 * gen-vic-finance-hr-authority-seed.js: the two Victorian authorities PROV moved
 * out of PROS 07/01, from the files Public Record Office Victoria publishes, into
 * shipped seeds.
 *
 *   node db/gen-vic-finance-hr-authority-seed.js           regenerate both seeds
 *   node db/gen-vic-finance-hr-authority-seed.js --check   regenerate in memory and compare;
 *                                                          exit 1 if a committed seed differs
 *
 *   PROS 25/06  Financial and Procurement Records   (file 2506.xlsx)  -> seed 0182
 *   PROS 24/03  Human Resources and Employee Records (file 2403.xlsx) -> seed 0183
 *
 * Build Specification BTC-SPEC-CRM-001, CRM-12. Both files were supplied by
 * Gloria Jean on 4 November 2026 and are kept as db/authorities/PROS_25-06.xlsx
 * and PROS_24-03.xlsx, each staged beside it as CSV, cell for cell. This reads
 * the CSV.
 *
 * Both files share one layout: Item Number, Function Title, Function Description,
 * Activity Title, Activity Description, Class Title, Class Description,
 * Retention Period (Years), Retention Period (Months), Disposal Trigger,
 * Disposal Action. It TRANSCRIBES. Nobody typed a period:
 *
 *   1. A function title of "*" means "the same function as the row above". Each
 *      function becomes a HEADING numbered by the first part of its items (1, 2,
 *      ...), with PROV's function title and description.
 *   2. The class title is PROV's Class Title. PROS 25/06 gives none, so the title
 *      is the first sentence of the class description.
 *   3. "Destroy" with a trigger the vocabulary already has ("action completed")
 *      is a destroy class with one trigger leg of PROV's years and months
 *      (0 and 0 means on completion).
 *   4. "Destroy" with a named date ("date of birth", "date of separation",
 *      "disposal of asset") is a destroy class whose leg is a named date the
 *      register can be given: Date of Birth, Date of Separation, Disposal Date.
 *   5. "Destroy" whose trigger is a sentence ("in accordance with service provider
 *      agreement", "28 days after last action or ...") is stored as REQUIRING
 *      REVIEW with PROV's period and sentence verbatim in the retention note.
 *   6. "Retain as State Archives, Transfer to PROV" is required as a State archive.
 *   7. The publisher's HTML entities (&nbsp;, &amp;) are decoded, and the two
 *      characters the file stores double encoded (an apostrophe and a dash, which
 *      appear as "â€™" and "â€“") are restored as ' and -. Nothing else is changed.
 *   Any action, trigger or number this does not know stops the generator.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const AUTHORITIES = [
  {
    number: 'PROS 25/06', src: 'PROS_25-06.csv', xlsx: 'PROS_25-06.xlsx', file: '2506.xlsx',
    out: '0182_vic_financial_procurement_disposal_authority.sql', tmp: '_vic_fp',
    title: 'Retention and Disposal Authority for Financial and Procurement Records',
    banner: ['VIC: RETENTION AND DISPOSAL AUTHORITY FOR FINANCIAL AND PROCUREMENT', '      RECORDS (PROS 25/06), PUBLIC RECORD OFFICE VICTORIA'],
    note: "PROS 25/06, from PROV's file 2506.xlsx. Replaces the financial management, contracting out, equipment and stores and fleet entries PROV has switched off in PROS 07/01. Used with PROS 09/05 and PROS 07/01. Classes whose event is stated only in words are marked for an officer to sentence.",
  },
  {
    number: 'PROS 24/03', src: 'PROS_24-03.csv', xlsx: 'PROS_24-03.xlsx', file: '2403.xlsx',
    out: '0183_vic_human_resources_disposal_authority.sql', tmp: '_vic_hr',
    title: 'Retention and Disposal Authority for Human Resources and Employee Records',
    banner: ['VIC: RETENTION AND DISPOSAL AUTHORITY FOR HUMAN RESOURCES AND EMPLOYEE', '      RECORDS (PROS 24/03), PUBLIC RECORD OFFICE VICTORIA'],
    note: "PROS 24/03, from PROV's file 2403.xlsx. Replaces the personnel, industrial relations, OH&S and staff development entries PROV has switched off in PROS 07/01. Used with PROS 09/05 and PROS 07/01. Classes whose event is stated only in words are marked for an officer to sentence.",
  },
];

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
const clean = (s) => String(s || '')
  .replace(/â€™/g, "'").replace(/â€“/g, '-')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/<\/?(em|strong|b|i|u|br|p)\s*\/?>/gi, ' ').replace(/ /g, ' ')
  .replace(/[ \t]+/g, ' ').trim();
const sql = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : `'${String(v).replace(/'/g, "''")}'`);
const TRIGGERS = { 'action completed': ['action_completed', null] };
const NAMED = { 'date of birth': 'Date of Birth', 'date of separation': 'Date of Separation', 'disposal of asset': 'Disposal Date' };
const ARCHIVE = /^retain as state archives(, transfer to prov)?$/i;
const COLUMNS = ['Item Number', 'Function Title (Term Title)', 'Function Description (Term Description)', 'Activity Title (Term Title)', 'Activity Description (Term Description)', 'Class Title', 'Class Description', 'Retention Period (Years)', 'Retention Period (Months)', 'Disposal Trigger', 'Disposal Action'];
const period = (y, m) => [y ? `${y} year${y === 1 ? '' : 's'}` : '', m ? `${m} month${m === 1 ? '' : 's'}` : ''].filter(Boolean).join(' ') || 'no minimum period';

function build(cfg) {
  const rows = parseCsv(fs.readFileSync(path.join(__dirname, 'authorities', cfg.src), 'utf8')).filter((r) => r.some((c) => String(c).trim() !== ''));
  const head = rows.shift();
  if (COLUMNS.some((h, i) => String(head[i] || '').trim() !== h)) throw new Error(`${cfg.number}: the file's columns are not the published ones: ${head.join(', ')}`);
  const classes = []; const legs = []; const seen = new Set();
  let fn = null; let fnDesc = null; let fnNo = null;
  for (const r of rows) {
    const [num, fTitle, fDesc, aTitle, aDesc, cTitle, cDesc, years, months, trigger, action] = r.map((c) => String(c ?? '').trim());
    if (!/^\d+\.\d+$/.test(num)) throw new Error(`${cfg.number}: item number "${num}" is not one this reads.`);
    if (seen.has(num)) throw new Error(`${cfg.number}: item ${num} appears twice.`);
    seen.add(num);
    if (aTitle || aDesc) throw new Error(`${cfg.number}: item ${num} has an activity; this file layout has none.`);
    const top = num.split('.')[0];
    if (fTitle !== '*') {
      fn = clean(fTitle); fnDesc = clean(fDesc) || null;
      if (top === fnNo) throw new Error(`${cfg.number}: function ${top} starts twice.`);
      fnNo = top;
      classes.push({ class_no: top, parent_class_no: null, title: fn, description: fnDesc, retention_note: null, disposal_action: 'retain_in_agency', requires_review: false, is_heading: true, retention_years: null, trigger_code: 'never', retain_style: null, function_name: fn });
    } else if (top !== fnNo) throw new Error(`${cfg.number}: item ${num} says "same function" but starts function ${top}.`);
    const description = clean(cDesc) || null;
    const title = clean(cTitle) || (description || num).split(/(?<=[.:;])\s/)[0].slice(0, 160).replace(/[.:;,\s]+$/, '');
    const y = years === '' ? 0 : Number(years); const m = months === '' ? 0 : Number(months);
    if (!Number.isInteger(y) || !Number.isInteger(m)) throw new Error(`${cfg.number}: item ${num} retention "${years}" years "${months}" months is not a whole number.`);
    const base = { class_no: num, parent_class_no: top, title, description, function_name: fn, is_heading: false, retain_style: 0 };
    const trig = clean(trigger); const t = trig.toLowerCase();
    if (ARCHIVE.test(action)) {
      if (y || m || trig) throw new Error(`${cfg.number}: item ${num} is a State archive with a period or trigger.`);
      classes.push({ ...base, retention_note: null, disposal_action: 'required_as_state_archive', requires_review: false, retention_years: null, trigger_code: 'never', retain_style: 1 });
    } else if (action === 'Destroy' && (TRIGGERS[t] || NAMED[t])) {
      const [field, name] = TRIGGERS[t] || ['UserDefined', NAMED[t]];
      classes.push({ ...base, retention_note: null, disposal_action: 'destroy', requires_review: false, retention_years: y, trigger_code: name || field });
      legs.push({ class_no: num, seq: 1, action: 'destroy', years: y, months: m, trigger_field: field, user_date_name: name });
    } else if (action === 'Destroy' && trig) {
      classes.push({ ...base, retention_note: `Destroy, ${period(y, m)}: ${trig}`, disposal_action: 'destroy', requires_review: true, retention_years: null, trigger_code: 'never' });
    } else throw new Error(`${cfg.number}: item ${num} disposal action "${action}" with trigger "${trigger}" is not one this reads.`);
  }

  const T = cfg.tmp; const out = [];
  const seed = cfg.out.slice(0, 4);
  out.push('-- =============================================================================');
  out.push(`-- ${seed}  ${cfg.banner[0]}`);
  out.push(`--${cfg.banner[1]}`);
  out.push('--');
  out.push('-- GENERATED by db/gen-vic-finance-hr-authority-seed.js from');
  out.push(`-- db/authorities/${cfg.src}. Do not edit by hand: change the source or the`);
  out.push('-- generator and regenerate. `--check` proves this file matches.');
  out.push('--');
  out.push(`-- ${classes.length} rows: ${classes.filter((c) => c.is_heading).length} functions, ${classes.filter((c) => !c.is_heading).length} classes, ${legs.length} trigger legs,`);
  out.push(`-- ${classes.filter((c) => c.requires_review).length} classes an officer sentences, ${classes.filter((c) => c.disposal_action === 'required_as_state_archive').length} State archives.`);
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
  (${sql(cfg.number)}, ${sql(cfg.title)}, 'Public Record Office Victoria',
   'general', 'draft', 'loaded', ${sql(`Shipped with iConciergeCRM, transcribed from db/authorities/${cfg.src}`)}, now(), true,
   ${sql(cfg.note)},
   'VIC', ${sql(cfg.xlsx)})
ON CONFLICT (upper(number)) DO NOTHING;`);
  out.push('');
  out.push(`CREATE TEMP TABLE ${T}_class (class_no text, parent_class_no text, title text, description text, retention_note text, disposal_action text, requires_review boolean, is_heading boolean, retention_years integer, trigger_code text, retain_style integer, function_name text) ON COMMIT DROP;`);
  out.push(`INSERT INTO ${T}_class VALUES`);
  out.push(classes.map((c) => `  (${[c.class_no, c.parent_class_no, c.title, c.description, c.retention_note, c.disposal_action, c.requires_review, c.is_heading, c.retention_years, c.trigger_code, c.retain_style, c.function_name].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class
  (authority_id, class_no, parent_class_no, title, description, retention_note, disposal_action, requires_review,
   is_heading, use_earliest, retention_years, trigger_code, retain_style, function_name, source_publisher, is_shipped, council_edited, is_active)
SELECT a.id, s.class_no, s.parent_class_no, s.title, s.description, s.retention_note, s.disposal_action, s.requires_review,
       s.is_heading, false, s.retention_years, s.trigger_code, s.retain_style, s.function_name, 'Public Record Office Victoria', true, false, true
  FROM ${T}_class s JOIN disposal.authority a ON upper(a.number) = upper(${sql(cfg.number)})
ON CONFLICT (authority_id, upper(class_no)) DO UPDATE SET
  parent_class_no = EXCLUDED.parent_class_no, title = EXCLUDED.title, description = EXCLUDED.description,
  retention_note = EXCLUDED.retention_note, disposal_action = EXCLUDED.disposal_action, requires_review = EXCLUDED.requires_review,
  is_heading = EXCLUDED.is_heading, retention_years = EXCLUDED.retention_years, trigger_code = EXCLUDED.trigger_code,
  retain_style = EXCLUDED.retain_style, function_name = EXCLUDED.function_name
 WHERE NOT disposal.class.council_edited;`);
  out.push('');
  out.push(`CREATE TEMP TABLE ${T}_trigger (class_no text, seq integer, action text, years integer, months integer, trigger_field text, user_date_name text) ON COMMIT DROP;`);
  out.push(`INSERT INTO ${T}_trigger VALUES`);
  out.push(legs.map((t) => `  (${[t.class_no, t.seq, t.action, t.years, t.months, t.trigger_field, t.user_date_name].map(sql).join(', ')})`).join(',\n') + ';');
  out.push('');
  out.push(`INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)
SELECT c.id, t.seq, t.action, t.years, t.months, t.trigger_field, t.user_date_name, 'NoRounding'
  FROM ${T}_trigger t
  JOIN disposal.authority a ON upper(a.number) = upper(${sql(cfg.number)})
  JOIN disposal.class c ON c.authority_id = a.id AND upper(c.class_no) = upper(t.class_no)
 WHERE NOT c.council_edited
ON CONFLICT (class_id, seq) DO UPDATE SET action = EXCLUDED.action, years = EXCLUDED.years, months = EXCLUDED.months,
  trigger_field = EXCLUDED.trigger_field, user_date_name = EXCLUDED.user_date_name;`);
  out.push('');
  out.push('SELECT * FROM disposal.apply_jurisdiction();');
  out.push('');
  return out.join('\n');
}

let bad = 0;
for (const cfg of AUTHORITIES) {
  const OUT = path.join(__dirname, 'seed', cfg.out);
  const text = build(cfg);
  if (process.argv.includes('--check')) {
    const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (have !== text) { console.error(`${cfg.out} does not match its source. Run: node db/gen-vic-finance-hr-authority-seed.js`); bad = 1; }
    else console.log(`${cfg.out} matches db/authorities/${cfg.src}.`);
  } else {
    fs.writeFileSync(OUT, text);
    console.log(`Wrote db/seed/${cfg.out}.`);
  }
}
process.exit(bad);
