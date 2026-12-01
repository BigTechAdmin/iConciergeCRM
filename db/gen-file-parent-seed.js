#!/usr/bin/env node
/* =============================================================================
 * gen-file-parent-seed.js — TURN THE CONTAINMENT REGISTRY INTO A SHIPPED SEED.
 *
 *   node db/gen-file-parent-seed.js            regenerate db/seed/0105_…sql
 *   node db/gen-file-parent-seed.js --check    regenerate into memory and compare;
 *                                              exit 1 if the committed seed differs
 *
 * ======================= THE FAILURE THIS EXISTS TO END ======================
 *
 * `records.file_parent` is the table both containment walks read —
 * `records.file_of` (0226) up, `records.file_members` (0227) down. Until now the
 * ONLY thing that ever put a row in it was `FileRegistryService`, which runs
 * inside the API: on the maintenance tick, and on first use.
 *
 * So after `node db/run.js migrate && node db/run.js seed`, on a machine where
 * the API has never booted, `records.file_parent` HAS ZERO ROWS. Every walk then
 * answers truthfully and uselessly: a development application is a file with no
 * parts, its six referral responses and eleven lodgement documents are on no
 * file at all, and `disposal.record_type_of` resolves each of them to a register
 * literally called 'da_referral' that no mapping can ever answer for.
 *
 * Nothing about that looks broken. A `psql` session answering "what is on this
 * file", an offline script, a cutover run driven from the command line, a
 * support engineer reading the register before anybody has opened a screen —
 * each of them sees a SHORT file and no error. That is the same failure the file
 * model was built to end (a Documents tab showing four documents on a file of
 * eleven), reintroduced by the install order.
 *
 * So the registry SHIPS, as a seed, and a fresh install is correct before the
 * API has ever run.
 *
 * ================= WHY THE CODE IS STILL THE SOURCE OF TRUTH =================
 *
 * apps/api/src/records/file-parts.ts stays the one list, and this generator
 * READS it. That is deliberate and it is the whole reason this is a generator
 * rather than a hand-written seed:
 *
 *   • the same list drives things SQL cannot — what the attachments controller
 *     will accept, and which register a document is described under as it is
 *     uploaded (`fileRegisterOf`). A seed maintained by hand would be a SECOND
 *     copy, and the first time somebody added a part to one and not the other,
 *     a council's documents would be attachable but unfiled, or filed but not
 *     attachable, with nothing saying so.
 *
 *   • `FileRegistryService` still runs, and still must: a council that UPGRADES
 *     gets new migrations, and seeds are re-runnable, but neither is guaranteed
 *     to have been re-run before the new code serves its first request. The seed
 *     makes a fresh install correct; the service keeps an upgraded one correct.
 *     They write the same rows from the same list, so they cannot disagree.
 *
 * db/recordfiletest.js closes the loop from both ends: it runs this generator
 * with `--check` (the committed seed still matches file-parts.ts), and it reads
 * `records.file_parent` STRAIGHT AFTER migrate+seed, BEFORE the API is started,
 * so a seed that was never regenerated fails the gate instead of shipping.
 *
 * ======================= NO DEPENDENCIES, EVER ==============================
 *
 * node:fs and node:path, and the compiled registry. This product ships as a zip
 * to council PCs that may have no internet; a build step that needs npm install
 * is a build step a council cannot run.
 * ===========================================================================*/
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'seed', '0105_record_file_parts.sql');
const REGISTRY = path.join(REPO, 'apps', 'api', 'dist', 'records', 'file-parts.js');

if (!fs.existsSync(REGISTRY)) {
  console.error(
    `\nThe containment registry has not been built.\n\n` +
    `  ${REGISTRY}\n\n` +
    `  This generator deliberately reads THE COMPILED REGISTRY rather than parsing the\n` +
    `  TypeScript, so the seed and the running product cannot be reading two different\n` +
    `  lists.\n` +
    `  Build the API first:   cd apps/api && npm run build\n`);
  process.exit(2);
}
const { FILE_PARTS } = require(REGISTRY);

/* ---------------------------------------------------------------------------
 *  SQL literals. Standard-conforming strings are on by default in PostgreSQL,
 *  so a backslash is a backslash and only the quote needs doubling.
 * ------------------------------------------------------------------------ */
const q = (v) => (v === null || v === undefined || v === '' ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

/* ---------------------------------------------------------------------------
 *  REFUSE A REGISTRY THE DATABASE WOULD REFUSE, HERE, WHERE IT IS ONE LINE.
 *
 *  `part_name_expr` is interpolated into dynamic SQL by `records.file_members`,
 *  and 0227 puts a CHECK on the column refusing a semicolon or a comment marker
 *  for exactly that reason. A generator that emitted such a value would produce
 *  a seed that fails halfway through an install with a constraint name and no
 *  clue which registry entry caused it. Caught at generation time instead, named
 *  by the entry.
 *
 *  The self-parent CHECK is the other one (0226): a sub-object that is its own
 *  parent is a loop that would hang the walk.
 * ------------------------------------------------------------------------ */
function validate(parts) {
  const seen = new Set();
  for (const p of parts) {
    if (!p.childEntity || !p.childTable || !p.parentIdCol || !p.parentEntity) {
      throw new Error(`A registry entry is incomplete: ${JSON.stringify(p)}`);
    }
    if (seen.has(p.childEntity)) {
      throw new Error(
        `'${p.childEntity}' appears twice in FILE_PARTS. child_entity is the primary key of ` +
        `records.file_parent, so one of the two would silently win and its documents would be ` +
        `walked up to the wrong file.`);
    }
    seen.add(p.childEntity);
    if (p.childEntity === p.parentEntity) {
      throw new Error(`'${p.childEntity}' is its own parent — file_parent_not_self_chk would refuse it, and the walk would loop.`);
    }
    if (p.partNameExpr && /[;]|--|\/\*/.test(p.partNameExpr)) {
      throw new Error(
        `'${p.childEntity}' has a part name expression containing a semicolon or a comment marker: ` +
        `${p.partNameExpr}. It is interpolated into dynamic SQL and file_parent_name_expr_chk refuses it.`);
    }
  }
}

/* ---------------------------------------------------------------------------
 *  Emit
 * ------------------------------------------------------------------------ */
function emit(parts) {
  const L = [];
  const w = (s = '') => L.push(s);

  const byParent = new Map();
  for (const p of parts) byParent.set(p.parentEntity, (byParent.get(p.parentEntity) ?? 0) + 1);
  const roots = [...byParent.entries()]
    .filter(([e]) => !parts.some((p) => p.childEntity === e))
    .sort((a, b) => b[1] - a[1]);

  w('-- =============================================================================');
  w('-- 0105_record_file_parts.sql');
  w('--');
  w('-- THE CONTAINMENT REGISTRY — WHAT CAN BE RAISED ON A FILE, AND ON WHAT.');
  w('--');
  w('-- ############################################################################');
  w('-- #  GENERATED FILE — DO NOT EDIT BY HAND.                                   #');
  w('-- #                                                                          #');
  w('-- #  Written by db/gen-file-parent-seed.js from the containment registry in  #');
  w('-- #  apps/api/src/records/file-parts.ts, which stays the ONE list. To change  #');
  w('-- #  anything here, change that file, rebuild the API and re-run the          #');
  w('-- #  generator. db/recordfiletest.js runs it with --check and fails if the    #');
  w('-- #  committed seed and the registry have drifted apart.                      #');
  w('-- ############################################################################');
  w('--');
  w('-- WHY THIS IS A SEED AT ALL');
  w('-- -----------------------------------------------------------------------------');
  w('-- `records.file_parent` is the table both containment walks read — file_of (0226)');
  w('-- up, file_members (0227) down. It used to be written ONLY by FileRegistryService,');
  w('-- which runs inside the API, so a database that had been migrated and seeded but');
  w('-- never served a request had an EMPTY registry: every development application was');
  w('-- a file with no parts, and every referral response, submission and inspection');
  w('-- report on it was on no file at all. Nothing looked wrong — a short file and a');
  w('-- clean answer is exactly what the file model exists to stop.');
  w('--');
  w('-- Anything reading the walk before the API has ever booted saw that: a psql');
  w('-- session, an offline script, a cutover run from the command line, a support');
  w('-- engineer answering "what is on this file".');
  w('--');
  w('-- So the registry ships. FileRegistryService still runs and still must — a council');
  w('-- that UPGRADES gets new code, and the seed is not guaranteed to have been re-run');
  w('-- before the new code serves its first request. Both write the same rows from the');
  w('-- same list, in the same shape, so they cannot disagree.');
  w('--');
  w('-- WHAT IS IN HERE');
  w('-- -----------------------------------------------------------------------------');
  w(`--   ${parts.length} sub-object kinds, hanging off ${roots.length} files:`);
  for (const [entity, n] of roots) w(`--     ${entity}: ${n} part(s) raised directly on the file`);
  const nested = parts.filter((p) => parts.some((x) => x.childEntity === p.parentEntity));
  if (nested.length) {
    w(`--   and ${nested.length} that ${nested.length === 1 ? 'is' : 'are'} a part OF A PART — ${nested.map((p) => `${p.childEntity} under ${p.parentEntity}`).join(', ')}.`);
    w('--     file_members walks breadth-first to depth 8 and file_of still resolves them');
    w('--     UP to the file, which is what makes an enforcement notice inherit the');
    w('--     development application\'s own disposal mapping rather than falling into a');
    w('--     register nothing can answer for.');
  }
  w('--');
  w('-- Reference data, not demonstration data: no @demo fence, so a clean install gets');
  w('-- all of it. Idempotent — re-running changes nothing.');
  w('-- =============================================================================');
  w();

  w('-- --- 1. The parts -----------------------------------------------------------');
  w('-- Staged and applied set-based, in ONE statement, for the same reason');
  w('-- FileRegistryService uses one: a council must never see half a registry, which');
  w('-- is a file view missing a branch for as long as the gap lasts.');
  w('WITH incoming (child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr) AS (');
  w('  VALUES');
  w(parts.map((p) => '    (' + [
    q(p.childEntity), q(p.childTable), q(p.parentIdCol), q(p.parentEntity),
    q(p.label), q(p.partLabel), q(p.partNameExpr ?? null),
  ].join(', ') + ')').join(',\n'));
  w('),');
  w('upserted AS (');
  w('  INSERT INTO records.file_parent');
  w('         (child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr, is_active)');
  w('  SELECT child_entity, child_table, parent_id_col, parent_entity, label, part_label,');
  w('         part_name_expr, true');
  w('    FROM incoming');
  w('  ON CONFLICT (child_entity) DO UPDATE');
  w('     SET child_table    = EXCLUDED.child_table,');
  w('         parent_id_col  = EXCLUDED.parent_id_col,');
  w('         parent_entity  = EXCLUDED.parent_entity,');
  w('         label          = EXCLUDED.label,');
  w('         part_label     = EXCLUDED.part_label,');
  w('         part_name_expr = EXCLUDED.part_name_expr,');
  w('         is_active      = true');
  w('  RETURNING child_entity');
  w(')');
  w('-- WITHDRAWN, NOT DELETED — the same rule FileRegistryService applies, and for the');
  w('-- same reason: a part removed from the code has documents attached under it in');
  w('-- some council\'s database. Deleting the row would orphan every one of them, and');
  w('-- they would appear on no file at all. is_active = false takes it out of the WALK');
  w('-- and leaves the row visible to anybody asking what happened; file_of then treats');
  w('-- those documents as their own file — still findable, still sentenced.');
  w('UPDATE records.file_parent p');
  w('   SET is_active = false');
  w(' WHERE p.is_active');
  w('   AND p.child_entity NOT IN (SELECT child_entity FROM incoming);');
  w();

  w('-- --- 2. Prove the registry actually landed -----------------------------------');
  w('-- A registry that arrived PARTLY is the one outcome worse than one that did not');
  w('-- arrive at all: the file view looks right and is missing a branch. run.js applies');
  w('-- each seed in its own transaction, so raising here rolls the whole thing back');
  w('-- rather than leaving a council with half a walk.');
  w('DO $verify$');
  w('DECLARE n_active int; n_bad int; bad text;');
  w('BEGIN');
  w('  SELECT count(*) INTO n_active FROM records.file_parent WHERE is_active;');
  w(`  IF n_active <> ${parts.length} THEN`);
  w(`    RAISE EXCEPTION 'records.file_parent holds % active parts, expected ${parts.length} — a branch of the file walk is missing, and the documents on it would be on no file at all', n_active;`);
  w('  END IF;');
  w('  -- Every part must name a table and a parent column that EXIST. A typo here is a');
  w('  -- walk that raises "column does not exist" the first time an officer opens a');
  w('  -- file, from inside a dynamic statement that names nothing they can act on.');
  w('  SELECT count(*), min(p.child_entity) INTO n_bad, bad');
  w('    FROM records.file_parent p');
  w('   WHERE p.is_active');
  w('     AND NOT EXISTS (');
  w('       SELECT 1 FROM information_schema.columns c');
  w('        WHERE c.table_schema = split_part(p.child_table, \'.\', 1)');
  w('          AND c.table_name   = split_part(p.child_table, \'.\', 2)');
  w('          AND c.column_name  = p.parent_id_col);');
  w('  IF n_bad > 0 THEN');
  w('    RAISE EXCEPTION \'% registered part(s), the first being %, name a table or parent column that does not exist — the file walk would fail the first time somebody opened a file\', n_bad, bad;');
  w('  END IF;');
  w('END');
  w('$verify$;');
  w();
  return L.join('\n') + '\n';
}

/* ------------------------------------------------------------------------- */
function main() {
  const parts = FILE_PARTS;
  if (!Array.isArray(parts) || !parts.length) {
    throw new Error('FILE_PARTS is empty. A seed that registers nothing would leave every file with no parts.');
  }
  validate(parts);
  const sql = emit(parts);
  const check = process.argv.includes('--check');
  const existing = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : null;

  if (check) {
    if (existing === sql) { console.log(`OK: ${path.relative(REPO, OUT)} matches apps/api/src/records/file-parts.ts.`); return; }
    console.error(
      `\n${path.relative(REPO, OUT)} does not match the containment registry.\n\n` +
      `  A part was added to (or changed in) apps/api/src/records/file-parts.ts and the\n` +
      `  shipped seed was not regenerated, so a FRESH INSTALL would have a file walk\n` +
      `  missing that branch until the API had booted at least once.\n\n` +
      `  Fix:  cd apps/api && npm run build && node ../../db/gen-file-parent-seed.js\n`);
    process.exit(1);
  }

  fs.writeFileSync(OUT, sql);
  console.log(`Wrote ${path.relative(REPO, OUT)}`);
  console.log(`  ${parts.length} parts: ${parts.map((p) => p.childEntity).join(', ')}`);
}

try { main(); }
catch (e) { console.error('\nGeneration failed: ' + e.message + '\n'); process.exit(1); }
