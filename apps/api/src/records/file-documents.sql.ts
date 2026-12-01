import { RECORD_COLUMNS } from '../storage/attachment-columns';
import { FILE_PARTS } from './file-parts';
import { normaliseRegister } from './record-registers';

/* =============================================================================
 * "EVERYTHING ON THIS FILE" — WRITTEN ONCE.
 *
 * ========================= WHY IT IS NOT TWO QUERIES =========================
 *
 * Two screens ask this question about the same record:
 *
 *   • the DOCUMENTS tab — the file itself: open it, download it, search it;
 *   • the RECORDS tab   — how many documents are on it, how many inherit the
 *                         record's classification, how many were filed
 *                         elsewhere by hand.
 *
 * Written twice, those two would disagree the first time anybody changed one of
 * them, and the disagreement is worse than either being wrong alone: an officer
 * would see "4 documents" beside a list of eleven and have no way to know which
 * number to believe — or, far worse, would see the same number in both places
 * while both quietly omitted the referral responses. So the FROM clause is built
 * here, once, and both services import it.
 *
 * ===================== WHY IT JOINS A SET INSTEAD OF WALKING =================
 *
 * `records.file_of()` (migration 0226) walks ONE document up to its file. Used to
 * answer "everything on this file" it would have to be applied to every
 * attachment in the council and the survivors kept — a cost driven by how many
 * documents the COUNCIL holds, not by how many are on this file.
 *
 * `records.file_members()` (migration 0227) is the same containment read
 * downwards: the file, plus every sub-object under it, found by one indexed
 * lookup per KIND of part. This joins the blob tables to THAT — one statement,
 * no per-document round trip, and a cost that does not move when a DA goes from
 * three documents to three hundred.
 *
 * ================= WHY THE COLUMN LIST IS NOT WRITTEN HERE ===================
 *
 * Every field below comes out of storage/attachment-columns.ts, which is the one
 * list of every place an uploaded file is stored. A blob column added there
 * appears on its record's file without anybody editing this file — and a column
 * left out of a hand-written join here would show as "no documents", which is
 * indistinguishable from a file that genuinely has none. That is the same reason
 * the `owner` spec lives in that list rather than on the screens that need it.
 * ===========================================================================*/

/**
 * The entity codes that can appear in the member set of a file in this register:
 * the register itself, plus every part reachable from it.
 *
 * Used only to SKIP blob columns that cannot possibly contribute. A column whose
 * register is a literal — `'service_request'` for the photographs table — would
 * otherwise be scanned in full to return nothing when a DA's file is opened,
 * because `'service_request' = m.member_entity` is a predicate the planner can
 * only evaluate per row.
 *
 * Bounded by the same eight hops as `records.file_of` and `file_members`, so a
 * cycle in the registry stops here too rather than spinning.
 */
export function memberEntities(register: string): string[] {
  const root = normaliseRegister(register, register);
  const out = new Set<string>([root]);
  let frontier = [root];
  for (let d = 0; d < 8 && frontier.length; d++) {
    const next: string[] = [];
    for (const e of frontier) {
      for (const p of FILE_PARTS) {
        if (p.parentEntity !== e || out.has(p.childEntity)) continue;
        out.add(p.childEntity);
        next.push(p.childEntity);
      }
    }
    frontier = next;
  }
  return [...out];
}

/**
 * The FROM clause of every file query: one row per stored document on the file,
 * with what raised it.
 *
 * Takes `$1` = the file's register and `$2` = the record's id. Produces a CTE
 * named `doc` — join it to `platform.record_metadata` and
 * `disposal.record_sentence` on (blob_table, blob_column, row_id), which is the
 * polymorphic identity both of those tables are keyed on.
 *
 * Columns:
 *   blob_table, blob_column, row_id   the AAD identity of the stored file
 *   file_name, mime_type, byte_size   what a person sees and how big it is
 *   raised_at, raised_by              when it arrived and who put it there
 *   part_entity, part_label, part_name  WHAT RAISED IT — 'da_referral',
 *                                     'Referral response', 'NSW Rural Fire
 *                                     Service'. NULL on the file's own row,
 *                                     which is the honest answer: a document
 *                                     attached to the application was not raised
 *                                     by anything, it IS the application's.
 *   depth                             0 for the file itself, 1 for a part of it
 *   download_path                     the route that serves the bytes, or NULL
 *
 * `used` is how many blob columns actually contributed. Zero means no blob column
 * in the product can hold a document for this register, which is a real answer
 * and not an error — but a caller that runs a `UNION ALL` of nothing gets a
 * syntax error, so it must check.
 */
export function fileDocumentsCte(register: string): { sql: string; used: number } {
  const members = memberEntities(register);
  const parts: string[] = [];

  for (const col of RECORD_COLUMNS) {
    const reg = col.records.owner.registerSql.trim();
    const literal = /^'([a-z_]+)'$/.exec(reg);
    if (literal && !members.includes(literal[1])) continue;

    // Not every table records these, and the absent ones say so rather than
    // being invented: a venue booking has no uploader column and no route that
    // serves its certificate of currency (see attachment-columns.ts).
    const size = col.sizeCol ? `t.${col.sizeCol}::bigint` : 'NULL::bigint';
    const mime = col.mimeCol ? `t.${col.mimeCol}::text` : 'NULL::text';
    const by = col.raisedByCol ? `t.${col.raisedByCol}` : 'NULL::uuid';
    const dl = col.downloadPath ? `'${col.downloadPath}'::text` : 'NULL::text';

    parts.push(`
      SELECT '${col.table}'::text  AS blob_table,
             '${col.column}'::text AS blob_column,
             t.id                  AS row_id,
             t.${col.nameCol}::text AS file_name,
             ${mime}               AS mime_type,
             ${size}               AS byte_size,
             t.${col.raisedAtCol}  AS raised_at,
             ${by}                 AS raised_by,
             ${dl}                 AS download_path,
             m.member_entity       AS part_entity,
             m.part_label          AS part_label,
             m.part_name           AS part_name,
             m.depth               AS depth
        FROM mem m
        JOIN ${col.table} t
          ON ${reg} = m.member_entity
         AND ${col.records.owner.recordIdSql} = m.member_record_id
       WHERE ${col.records.presentSql}`);
  }

  /* MATERIALIZED is not decoration. Without it PostgreSQL is entitled to inline
   * the set-returning function into each arm of the UNION, which would run the
   * whole descent once per blob column instead of once per file — and the
   * descent is the expensive half. Stated, so the cost is a property of the
   * query rather than of the planner's mood. */
  const sql = `
    WITH mem AS MATERIALIZED (
      SELECT member_entity, member_record_id, part_label, part_name, depth
        FROM records.file_members($1, $2::uuid)
    ),
    doc AS (${parts.join('\n      UNION ALL\n')})`;

  return { sql, used: parts.length };
}
