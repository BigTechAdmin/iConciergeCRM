#!/usr/bin/env node
/* =============================================================================
 * gen-authority-seed.js — TURN THE PUBLISHED AUTHORITIES INTO A SHIPPED SEED.
 *
 *   node db/gen-authority-seed.js            regenerate db/seed/0098_…sql
 *   node db/gen-authority-seed.js --check    regenerate into memory and compare;
 *                                            exit 1 if the committed seed differs
 *
 * ============================== WHY A GENERATOR ==============================
 *
 * Every NSW council runs the same ten retention and disposal authorities, and
 * until now LGERP shipped none of their classes: a records officer had to export
 * each authority to CSV and load it through the migration wizard before the
 * council could sentence a single record. The reasoning was sound — a retention
 * period typed in from memory that comes out one year short is an unlawful
 * destruction — but the consequence was that a fresh install could not dispose
 * of anything, and the ten files a council needs are identical for all of them.
 *
 * So they ship. What makes that safe is that NOBODY TYPED THEM. This script
 * reads the exports State Archives publish, staged verbatim in db/authorities/,
 * parses them with the SAME parser the upload path uses
 * (apps/api/src/disposal/authority-file.ts), and writes the seed. The seed is
 * committed, so an install performs no parsing and gets byte-identical data
 * every time; and because the generator is deterministic, `--check` proves the
 * committed seed still matches its sources.
 *
 * ========================== WHY THE OUTPUT IS COMMITTED ======================
 *
 * The alternative — reading db/authorities/ at install time — would make a
 * council's install depend on eighteen text files being present, readable and
 * unmodified on the machine, and would put a parser in the path of `db/run.js
 * seed`, which is deliberately a plain SQL runner with no logic in it. A
 * committed .sql file is inspectable, diffable, and applies inside the same
 * transaction as every other seed.
 *
 * db/authorities/ still ships in the package, for a different reason: a council
 * that downloads a REVISED authority from State Archives loads it through
 * Administration → Disposal Authorities, and having the originals beside the
 * seed is what lets them see exactly what they are replacing.
 *
 * ======================= NO DEPENDENCIES, EVER ==============================
 *
 * node:fs and node:path, and the compiled parser. This product ships as a zip to
 * council PCs that may have no internet; a build step that needs npm install is
 * a build step a council cannot run.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const AUTH_DIR = path.join(__dirname, 'authorities');
const OUT = path.join(__dirname, 'seed', '0098_disposal_authority_classes.sql');
const PARSER = path.join(REPO, 'apps', 'api', 'dist', 'disposal', 'authority-file.js');

if (!fs.existsSync(PARSER)) {
  console.error(
    `\nThe authority parser has not been built.\n\n` +
    `  ${PARSER}\n\n` +
    `  This generator deliberately uses THE SAME parser the upload path uses, so that a\n` +
    `  shipped authority and one a council loads themselves can never be read differently.\n` +
    `  Build the API first:   cd apps/api && npm run build\n`);
  process.exit(2);
}
const A = require(PARSER);

/* ---------------------------------------------------------------------------
 *  SQL literals. Standard-conforming strings are on by default in PostgreSQL,
 *  so a backslash is a backslash and only the quote needs doubling.
 * ------------------------------------------------------------------------ */
const q = (v) => (v === null || v === undefined || v === '' ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const qd = (v) => (v ? `DATE '${v}'` : 'NULL');
const qb = (v) => (v === null || v === undefined ? 'NULL' : v ? 'true' : 'false');
const qn = (v) => (v === null || v === undefined ? 'NULL' : String(v));

/* ---------------------------------------------------------------------------
 *  Read every staged file.
 * ------------------------------------------------------------------------ */
function readFile(name) {
  const p = path.join(AUTH_DIR, name);
  if (!fs.existsSync(p)) throw new Error(`db/authorities/${name} is missing — the authority cannot be transcribed without it.`);
  return A.parseAuthorityFile(fs.readFileSync(p));
}

/**
 * The function and activity a class sits under, from the authority's OWN
 * hierarchy rather than from a guess.
 *
 * The export gives every row a `Parent Schedule`, so the chain from the root is
 * unambiguous. Depth 1 under the root is the FUNCTION ("AMALGAMATIONS AND
 * BOUNDARY CHANGES"); the immediate parent, where it is not the function itself,
 * is the ACTIVITY. Both are the published titles, not paraphrases — they are
 * what a records officer sees in the authority and what a destruction
 * certificate has to be able to quote.
 */
function ancestry(classes) {
  const byNo = new Map(classes.map((c) => [c.classNo.toUpperCase(), c]));
  const chainOf = (c) => {
    const out = [];
    let cur = c, guard = 0;
    while (cur && guard++ < 20) {
      out.unshift(cur);
      cur = cur.parentClassNo ? byNo.get(cur.parentClassNo.toUpperCase()) : null;
    }
    return out;
  };
  for (const c of classes) {
    const chain = chainOf(c);
    // chain[0] is the authority root (FA450-00.00), chain[1] the function.
    c.functionName = chain.length > 1 && chain[1] !== c ? chain[1].title : null;
    const parent = chain.length > 1 ? chain[chain.length - 2] : null;
    c.activityName = parent && parent !== chain[1] ? parent.title : null;
  }
}

function build() {
  const authorities = [];
  const classes = [];
  const triggers = [];
  const classifications = [];
  const stats = { legs: 0, headings: 0, withTriggers: 0, multi: 0, months: 0, retainStyle1: 0, archived: 0, noSchedRef: 0 };

  for (const spec of A.SHIPPED_AUTHORITIES) {
    const sched = readFile(spec.scheduleFile);
    if (sched.kind !== 'schedule') throw new Error(`${spec.scheduleFile} is not a schedule export.`);

    const parsed = sched.rows.map((r, i) => {
      try { return A.scheduleRowToClass(r); }
      catch (e) { throw new Error(`${spec.scheduleFile} row ${i + 2}: ${e.message}`); }
    });
    if (parsed.length !== spec.expectedClasses) {
      throw new Error(
        `${spec.scheduleFile} produced ${parsed.length} classes; ${spec.number} has ${spec.expectedClasses}. ` +
        `A count that has moved means either the file changed or a row was dropped, and neither may pass silently through a legal instrument.`);
    }
    const wrongAuthority = parsed.filter((c) => c.authorityNumber !== spec.number);
    if (wrongAuthority.length) {
      throw new Error(
        `${spec.scheduleFile} contains ${wrongAuthority.length} class(es) numbered for a different authority ` +
        `(${[...new Set(wrongAuthority.map((c) => c.authorityNumber))].join(', ')}), not ${spec.number}.`);
    }
    ancestry(parsed);

    // The authority's own root entry — FA450-00.00 — carries the instrument's
    // title, its scope note and its active date range. Its identity is taken
    // from the file rather than restated here wherever the file has it.
    const root = parsed.find((c) => /-(00\.)*00$/.test(c.classNo)) || parsed[0];

    authorities.push({
      number: spec.number,
      title: spec.title,
      kind: spec.kind,
      note: root.description,
      activeFrom: root.activeFrom,
      activeTo: root.activeTo,
      sourceIdentifier: root.sourceIdentifier,
      scheduleFile: spec.scheduleFile,
      classificationFile: spec.classificationFile,
    });

    for (const c of parsed) {
      classes.push(c);
      if (c.isHeading) stats.headings++; else stats.withTriggers++;
      if (c.triggers.length > 1) stats.multi++;
      if (A.isStateArchiveStyle(c)) stats.retainStyle1++;
      c.triggers.forEach((t, i) => {
        triggers.push({ authorityNumber: c.authorityNumber, classNo: c.classNo, seq: i + 1, ...t });
        stats.legs++;
        if (t.months > 0) stats.months++;
        if (t.action === 'state_archive') stats.archived++;
      });
    }

    if (spec.classificationFile) {
      const cl = readFile(spec.classificationFile);
      if (cl.kind !== 'classification') throw new Error(`${spec.classificationFile} is not a classification export.`);
      cl.rows.forEach((r, i) => {
        let rec;
        try { rec = A.classificationRowToRecord(r); }
        catch (e) { throw new Error(`${spec.classificationFile} row ${i + 2}: ${e.message}`); }
        if (!rec.scheduleClassNo) stats.noSchedRef++;
        // An entry with no schedule reference belongs to the scheme it was
        // published in; that is a fact about the FILE, not a guess about the
        // number. An entry that names a schedule class belongs to the authority
        // that class is numbered for, which is the same thing every time.
        classifications.push({ ...rec, authorityNumber: rec.authorityNumber || spec.number, sourceFile: spec.classificationFile });
      });
    }
  }

  return { authorities, classes, triggers, classifications, stats };
}

/* ---------------------------------------------------------------------------
 *  Emit
 * ------------------------------------------------------------------------ */
function emit(model) {
  const { authorities, classes, triggers, classifications, stats } = model;
  const L = [];
  const w = (s = '') => L.push(s);

  w('-- =============================================================================');
  w('-- 0098_disposal_authority_classes.sql');
  w('--');
  w('-- THE TEN PUBLISHED NSW RETENTION AND DISPOSAL AUTHORITIES, TRANSCRIBED.');
  w('--');
  w('-- ############################################################################');
  w('-- #  GENERATED FILE — DO NOT EDIT BY HAND.                                   #');
  w('-- #                                                                          #');
  w('-- #  Written by db/gen-authority-seed.js from the State Archives exports in  #');
  w('-- #  db/authorities/, using the same parser the upload path uses             #');
  w('-- #  (apps/api/src/disposal/authority-file.ts). To change anything here,     #');
  w('-- #  replace the published export and re-run the generator. A hand edit is   #');
  w('-- #  a legal instrument amended by somebody who did not sign it, and         #');
  w('-- #  db/authorityloadtest.js will fail on it.                                #');
  w('-- ############################################################################');
  w('--');
  w('-- WHAT IS IN HERE, AND WHY EACH NUMBER IS STATED');
  w('-- -----------------------------------------------------------------------------');
  w(`--   ${authorities.length} authorities: ${authorities.map((a) => a.number).join(', ')}`);
  w(`--   ${classes.length} disposal classes — ${stats.withTriggers} carrying a disposal instruction,`);
  w(`--       ${stats.headings} headings (a function or an activity; nothing may be sentenced to one)`);
  w(`--   ${stats.legs} trigger legs, of which ${stats.multi} classes carry MORE THAN ONE and the`);
  w('--       LONGEST governs — "whichever is the longer". Those are the child, patient');
  w('--       and care-recipient classes; collapsing one to a single leg destroys a');
  w('--       record years early. See migration 0218.');
  w(`--   ${stats.months} classes are measured in MONTHS, not years. A months value dropped is a`);
  w('--       destruction due immediately.');
  w(`--   ${stats.retainStyle1} classes are Retain Style 1 (required as State archives) and ${stats.archived} trigger`);
  w('--       legs say Archived. The totals agree; six individual ROWS do not, so both');
  w('--       columns are stored and neither is derived from the other.');
  w(`--   ${classifications.length} classification entries — the business classification scheme, the tree an`);
  w(`--       officer files into. ${classifications.length - stats.noSchedRef} of them name a schedule class; ${stats.noSchedRef} name none`);
  w('--       and are reported as unresolved rather than pointed at a guess.');
  w('--');
  w('-- HOW A COUNCIL AMENDS ANY OF IT');
  w('-- -----------------------------------------------------------------------------');
  w('-- Everything here ships `is_shipped = true`. A council holds the State Records Act');
  w('-- delegation, not BTC, so they MAY amend a class — and when they do, the screen');
  w('-- sets `council_edited`. Every upsert below is fenced on `NOT council_edited`, so a');
  w('-- future update replaces what nobody touched and leaves their corrections alone.');
  w('-- That is the whole point of having both columns.');
  w('--');
  w('-- Reference data, not demonstration data: no @demo fence, so a clean install gets');
  w('-- all of it. Idempotent — re-running changes nothing.');
  w('-- =============================================================================');
  w();

  // --- authorities ---------------------------------------------------------
  w('-- --- 1. The authorities ------------------------------------------------------');
  w('-- `class_load_state = \'loaded\'` is asserted here rather than left to the loader:');
  w('-- these classes did not arrive through an upload, they shipped, and \'not_loaded\'');
  w('-- is what BLOCKS disposal. An authority that ships complete and reads not_loaded');
  w('-- would leave every council unable to dispose of anything with no way to find out');
  w('-- why.');
  w('INSERT INTO disposal.authority');
  w('  (number, title, issuer, kind, status, class_load_state, class_source, classes_loaded_at,');
  w('   is_shipped, note, active_from, active_to, schedule_source_file, classification_source_file, source_identifier)');
  w('VALUES');
  w(authorities.map((a) => '  (' + [
    q(a.number), q(a.title), q('NSW State Archives and Records'), q(a.kind),
    q('in_force'), q('loaded'),
    q(`Shipped with LGERP, transcribed from db/authorities/${a.scheduleFile}`),
    'now()', 'true', q(a.note), qd(a.activeFrom), qd(a.activeTo),
    q(a.scheduleFile), q(a.classificationFile), q(a.sourceIdentifier),
  ].join(', ') + ')').join(',\n'));
  w('ON CONFLICT (upper(number)) DO UPDATE SET');
  w('  title = EXCLUDED.title, issuer = EXCLUDED.issuer, kind = EXCLUDED.kind,');
  w('  status = EXCLUDED.status, class_load_state = EXCLUDED.class_load_state,');
  w('  class_source = EXCLUDED.class_source, is_shipped = true, note = EXCLUDED.note,');
  w('  active_from = EXCLUDED.active_from, active_to = EXCLUDED.active_to,');
  w('  schedule_source_file = EXCLUDED.schedule_source_file,');
  w('  classification_source_file = EXCLUDED.classification_source_file,');
  w('  source_identifier = EXCLUDED.source_identifier, updated_at = now()');
  w('WHERE NOT disposal.authority.council_edited;');
  w();

  // --- staging: classes ----------------------------------------------------
  w('-- --- 2. The classes ----------------------------------------------------------');
  w('-- Staged into a temporary table and then applied set-based, so the whole');
  w('-- instrument arrives in one statement rather than 1,491 round trips, and so the');
  w('-- join to the authority is made once.');
  w('CREATE TEMP TABLE _auth_class (');
  w('  authority_number text, class_no text, parent_class_no text, title text, description text,');
  w('  retention_note text, disposal_action text, requires_review boolean, is_heading boolean,');
  w('  use_earliest boolean, retention_years int, trigger_code text, retain_style int,');
  w('  retain_jurisdictions text, agency_specific boolean, only_dispose_inactive boolean,');
  w('  ignore_blank_due_date boolean, source_publisher text, active_from date, active_to date,');
  w('  source_identifier text, function_name text, activity_name text');
  w(') ON COMMIT DROP;');
  w();
  w('INSERT INTO _auth_class VALUES');
  w(classes.map((c) => '  (' + [
    q(c.authorityNumber), q(c.classNo), q(c.parentClassNo), q(c.title), q(c.description),
    q(c.retentionNote), q(c.disposalAction), qb(c.requiresReview), qb(c.isHeading),
    qb(c.useEarliest), qn(c.summaryYears), q(c.summaryTrigger), qn(c.retainStyle),
    q(c.retainJurisdictions), qb(c.agencySpecific), qb(c.onlyDisposeInactive),
    qb(c.ignoreBlankDueDate), q(c.sourcePublisher), qd(c.activeFrom), qd(c.activeTo),
    q(c.sourceIdentifier), q(c.functionName), q(c.activityName),
  ].join(',') + ')').join(',\n') + ';');
  w();
  w('INSERT INTO disposal.class');
  w('  (authority_id, class_no, parent_class_no, title, description, retention_note,');
  w('   disposal_action, requires_review, is_heading, use_earliest, retention_years, trigger_code,');
  w('   retain_style, retain_jurisdictions, agency_specific, only_dispose_inactive,');
  w('   ignore_blank_due_date, source_publisher, active_from, active_to, source_identifier,');
  w('   function_name, activity_name, is_shipped, council_edited, is_active)');
  w('SELECT a.id, s.class_no, s.parent_class_no, s.title, s.description, s.retention_note,');
  w('       s.disposal_action, s.requires_review, s.is_heading, s.use_earliest, s.retention_years,');
  w('       s.trigger_code, s.retain_style, s.retain_jurisdictions, s.agency_specific,');
  w('       s.only_dispose_inactive, s.ignore_blank_due_date, s.source_publisher,');
  w('       s.active_from, s.active_to, s.source_identifier, s.function_name, s.activity_name,');
  w('       true, false, true');
  w('  FROM _auth_class s');
  w('  JOIN disposal.authority a ON upper(a.number) = upper(s.authority_number)');
  w('ON CONFLICT (authority_id, upper(class_no)) DO UPDATE SET');
  w('  parent_class_no = EXCLUDED.parent_class_no, title = EXCLUDED.title,');
  w('  description = EXCLUDED.description, retention_note = EXCLUDED.retention_note,');
  w('  disposal_action = EXCLUDED.disposal_action, requires_review = EXCLUDED.requires_review,');
  w('  is_heading = EXCLUDED.is_heading, use_earliest = EXCLUDED.use_earliest,');
  w('  retention_years = EXCLUDED.retention_years, trigger_code = EXCLUDED.trigger_code,');
  w('  retain_style = EXCLUDED.retain_style, retain_jurisdictions = EXCLUDED.retain_jurisdictions,');
  w('  agency_specific = EXCLUDED.agency_specific, only_dispose_inactive = EXCLUDED.only_dispose_inactive,');
  w('  ignore_blank_due_date = EXCLUDED.ignore_blank_due_date, source_publisher = EXCLUDED.source_publisher,');
  w('  active_from = EXCLUDED.active_from, active_to = EXCLUDED.active_to,');
  w('  source_identifier = EXCLUDED.source_identifier, function_name = EXCLUDED.function_name,');
  w('  activity_name = EXCLUDED.activity_name, is_shipped = true, is_active = true, updated_at = now()');
  w('WHERE NOT disposal.class.council_edited;');
  w();

  // --- staging: triggers ---------------------------------------------------
  w('-- --- 3. The triggers ---------------------------------------------------------');
  w('-- A class may have up to three, and the LONGEST governs. `seq` is the ordinal');
  w('-- within the class, which is what disposal.due_on_multi() aligns its date array');
  w('-- against, so it must be stable — hence delete-then-insert for the classes this');
  w('-- seed owns rather than an upsert that could leave a stale fourth leg behind.');
  w('CREATE TEMP TABLE _auth_trigger (');
  w('  authority_number text, class_no text, seq int, action text, years int, months int,');
  w('  trigger_field text, user_date_name text, rounding text');
  w(') ON COMMIT DROP;');
  w();
  w('INSERT INTO _auth_trigger VALUES');
  w(triggers.map((t) => '  (' + [
    q(t.authorityNumber), q(t.classNo), String(t.seq), q(t.action),
    String(t.years), String(t.months), q(t.triggerField), q(t.userDateName), q(t.rounding),
  ].join(',') + ')').join(',\n') + ';');
  w();
  w('DELETE FROM disposal.class_trigger ct');
  w('  USING disposal.class c, disposal.authority a');
  w(' WHERE ct.class_id = c.id AND c.authority_id = a.id AND c.is_shipped AND NOT c.council_edited');
  w('   AND EXISTS (SELECT 1 FROM _auth_trigger t');
  w('                WHERE upper(t.authority_number) = upper(a.number) AND upper(t.class_no) = upper(c.class_no));');
  w();
  w('INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)');
  w('SELECT c.id, t.seq, t.action, t.years, t.months, t.trigger_field, t.user_date_name, t.rounding');
  w('  FROM _auth_trigger t');
  w('  JOIN disposal.authority a ON upper(a.number) = upper(t.authority_number)');
  w('  JOIN disposal.class c ON c.authority_id = a.id AND upper(c.class_no) = upper(t.class_no)');
  w(' WHERE NOT c.council_edited');
  w('ON CONFLICT (class_id, seq) DO UPDATE SET');
  w('  action = EXCLUDED.action, years = EXCLUDED.years, months = EXCLUDED.months,');
  w('  trigger_field = EXCLUDED.trigger_field, user_date_name = EXCLUDED.user_date_name,');
  w('  rounding = EXCLUDED.rounding;');
  w();

  // --- classifications -----------------------------------------------------
  w('-- --- 4. The business classification scheme -----------------------------------');
  w('-- What a person actually chooses. The schedule is what follows from it.');
  w('CREATE TEMP TABLE _auth_classification (');
  w('  authority_number text, number text, name text, parent_number text, level_number text,');
  w('  schedule_class_no text, notes text, record_pattern text, sub_pattern text,');
  w('  approved boolean, active_from date, active_to date, source_identifier text');
  w(') ON COMMIT DROP;');
  w();
  w('INSERT INTO _auth_classification VALUES');
  w(classifications.map((c) => '  (' + [
    q(c.authorityNumber), q(c.number), q(c.name), q(c.parentNumber), q(c.levelNumber),
    q(c.scheduleClassNo), q(c.notes), q(c.recordPattern), q(c.subPattern),
    qb(c.approved), qd(c.activeFrom), qd(c.activeTo), q(c.sourceIdentifier),
  ].join(',') + ')').join(',\n') + ';');
  w();
  w('INSERT INTO disposal.classification');
  w('  (authority_id, number, name, parent_number, level_number, schedule_class_no, notes,');
  w('   record_pattern, sub_pattern, approved, active_from, active_to, source_identifier,');
  w('   is_shipped, council_edited, is_active)');
  w('SELECT a.id, s.number, s.name, s.parent_number, s.level_number, s.schedule_class_no, s.notes,');
  w('       s.record_pattern, s.sub_pattern, s.approved, s.active_from, s.active_to,');
  w('       s.source_identifier, true, false, true');
  w('  FROM _auth_classification s');
  w('  JOIN disposal.authority a ON upper(a.number) = upper(s.authority_number)');
  w('ON CONFLICT (authority_id, upper(number)) DO UPDATE SET');
  w('  name = EXCLUDED.name, parent_number = EXCLUDED.parent_number,');
  w('  level_number = EXCLUDED.level_number, schedule_class_no = EXCLUDED.schedule_class_no,');
  w('  notes = EXCLUDED.notes, record_pattern = EXCLUDED.record_pattern,');
  w('  sub_pattern = EXCLUDED.sub_pattern, approved = EXCLUDED.approved,');
  w('  active_from = EXCLUDED.active_from, active_to = EXCLUDED.active_to,');
  w('  source_identifier = EXCLUDED.source_identifier, is_shipped = true,');
  w('  is_active = true, updated_at = now()');
  w('WHERE NOT disposal.classification.council_edited;');
  w();
  w('-- Join the two halves. Idempotent, and it only ever ADDS a resolution — see 0219.');
  w('SELECT disposal.resolve_classifications();');
  w();

  // --- verification --------------------------------------------------------
  w('-- --- 5. Prove nothing was dropped -------------------------------------------');
  w('-- The seed refuses to complete if the counts are not the counts of the published');
  w('-- instruments. A partly-applied legal instrument is the one outcome worse than a');
  w('-- failed install: it looks loaded, it unblocks disposal, and the classes that did');
  w('-- not arrive are invisible. run.js applies each seed in its own transaction, so');
  w('-- raising here rolls the whole thing back rather than leaving half of it.');
  w('DO $verify$');
  w('DECLARE n_auth int; n_class int; n_trig int; n_head int; n_multi int; n_cl int; n_res int; n_arch int; n_style int;');
  w('BEGIN');
  w('  SELECT count(*) INTO n_auth  FROM disposal.authority WHERE is_shipped;');
  w('  SELECT count(*) INTO n_class FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id WHERE a.is_shipped;');
  w('  SELECT count(*) INTO n_trig  FROM disposal.class_trigger t JOIN disposal.class c ON c.id=t.class_id');
  w('                                JOIN disposal.authority a ON a.id=c.authority_id WHERE a.is_shipped;');
  w('  SELECT count(*) INTO n_head  FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id WHERE a.is_shipped AND c.is_heading;');
  w('  SELECT count(*) INTO n_multi FROM (SELECT t.class_id FROM disposal.class_trigger t GROUP BY t.class_id HAVING count(*) > 1) x;');
  w('  SELECT count(*) INTO n_cl    FROM disposal.classification;');
  w('  SELECT count(*) INTO n_res   FROM disposal.classification WHERE class_id IS NOT NULL;');
  w('  SELECT count(*) INTO n_arch  FROM disposal.class_trigger WHERE action = \'state_archive\';');
  w('  SELECT count(*) INTO n_style FROM disposal.class WHERE retain_style = 1;');
  w(`  IF n_auth <> ${authorities.length} THEN RAISE EXCEPTION 'disposal: % shipped authorities, expected ${authorities.length}', n_auth; END IF;`);
  w(`  IF n_class <> ${classes.length} THEN RAISE EXCEPTION 'disposal: % shipped classes, expected ${classes.length} — a class of a legal instrument was dropped', n_class; END IF;`);
  w(`  IF n_trig <> ${triggers.length} THEN RAISE EXCEPTION 'disposal: % trigger legs, expected ${triggers.length} — a retention period was dropped', n_trig; END IF;`);
  w(`  IF n_head <> ${stats.headings} THEN RAISE EXCEPTION 'disposal: % headings, expected ${stats.headings}', n_head; END IF;`);
  w(`  IF n_multi <> ${stats.multi} THEN RAISE EXCEPTION 'disposal: % multi-trigger classes, expected ${stats.multi} — collapsing one destroys records years early', n_multi; END IF;`);
  w(`  IF n_cl <> ${classifications.length} THEN RAISE EXCEPTION 'disposal: % classification entries, expected ${classifications.length}', n_cl; END IF;`);
  w(`  IF n_res <> ${classifications.length - stats.noSchedRef} THEN RAISE EXCEPTION 'disposal: % classifications resolved to a class, expected ${classifications.length - stats.noSchedRef}', n_res; END IF;`);
  w(`  IF n_arch <> ${stats.archived} OR n_style <> ${stats.retainStyle1} THEN`);
  w('    RAISE EXCEPTION \'disposal: % Archived trigger legs and % Retain Style 1 classes — the two must agree in total (expected ' + stats.archived + ' each); reading TRUE as false turns "required as State archives" into "destroy"\', n_arch, n_style;');
  w('  END IF;');
  w('END');
  w('$verify$;');
  w();
  return L.join('\n') + '\n';
}

/* ------------------------------------------------------------------------- */
function main() {
  const model = build();
  const sql = emit(model);
  const check = process.argv.includes('--check');
  const existing = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;

  if (check) {
    if (existing === sql) { console.log(`OK: ${path.relative(REPO, OUT)} matches db/authorities/.`); return; }
    console.error(
      `\n${path.relative(REPO, OUT)} does not match db/authorities/.\n\n` +
      `  The shipped seed and the published exports have drifted apart. Whichever changed,\n` +
      `  the answer is the same: run  node db/gen-authority-seed.js  and commit the result.\n`);
    process.exit(1);
  }

  fs.writeFileSync(OUT, sql);
  const { authorities, classes, triggers, classifications, stats } = model;
  console.log(`Wrote ${path.relative(REPO, OUT)} (${(Buffer.byteLength(sql) / 1048576).toFixed(2)} MB)`);
  console.log(`  ${authorities.length} authorities: ${authorities.map((a) => `${a.number} ${classes.filter((c) => c.authorityNumber === a.number).length}`).join(', ')}`);
  console.log(`  ${classes.length} classes (${stats.withTriggers} with a disposal instruction, ${stats.headings} headings)`);
  console.log(`  ${triggers.length} trigger legs; ${stats.multi} classes with more than one; ${stats.months} measured in months`);
  console.log(`  ${stats.retainStyle1} Retain Style 1 vs ${stats.archived} Archived trigger legs`);
  console.log(`  ${classifications.length} classifications, ${classifications.length - stats.noSchedRef} naming a schedule class`);
}

try { main(); }
catch (e) { console.error('\nGeneration failed: ' + e.message + '\n'); process.exit(1); }
