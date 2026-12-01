/* =============================================================================
 * What a register prints in a blank cell.
 *
 * Idempotent, reference data. Migration 0258 added `list_empty_text` and
 * explains why a form placeholder must not be printed into a list cell. This is
 * the backfill, and it lives in a seed because migrations run BEFORE seeds: in
 * the migration there are no field definitions to update on a fresh install,
 * and an UPDATE that matches nothing is how a fix comes to be believed in
 * without ever having run.
 *
 * Only text already written as a STATEMENT about absence is carried across. A
 * prompt is left behind, and a NULL prints nothing, which is what a blank cell
 * in a register has always meant.
 * ===========================================================================*/
UPDATE meta.field_definition
   SET list_empty_text = empty_text
 WHERE list_empty_text IS NULL
   AND empty_text IS NOT NULL
   AND btrim(empty_text) <> ''
   AND empty_text NOT LIKE '%…%'
   AND empty_text NOT LIKE '%...%'
   AND empty_text NOT LIKE '%@%'
   AND empty_text NOT LIKE '$%'
   AND lower(btrim(empty_text)) !~ '^(select|choose|pick|enter|type|search|add|start typing|e\.g\.)';
