-- =============================================================================
-- 0105_record_file_parts.sql
--
-- THE CONTAINMENT REGISTRY — WHAT CAN BE RAISED ON A FILE, AND ON WHAT.
--
-- ############################################################################
-- #  GENERATED FILE — DO NOT EDIT BY HAND.                                   #
-- #                                                                          #
-- #  Written by db/gen-file-parent-seed.js from the containment registry in  #
-- #  apps/api/src/records/file-parts.ts, which stays the ONE list. To change  #
-- #  anything here, change that file, rebuild the API and re-run the          #
-- #  generator. db/recordfiletest.js runs it with --check and fails if the    #
-- #  committed seed and the registry have drifted apart.                      #
-- ############################################################################
--
-- WHY THIS IS A SEED AT ALL
-- -----------------------------------------------------------------------------
-- `records.file_parent` is the table both containment walks read — file_of (0226)
-- up, file_members (0227) down. It used to be written ONLY by FileRegistryService,
-- which runs inside the API, so a database that had been migrated and seeded but
-- never served a request had an EMPTY registry: every development application was
-- a file with no parts, and every referral response, submission and inspection
-- report on it was on no file at all. Nothing looked wrong — a short file and a
-- clean answer is exactly what the file model exists to stop.
--
-- Anything reading the walk before the API has ever booted saw that: a psql
-- session, an offline script, a cutover run from the command line, a support
-- engineer answering "what is on this file".
--
-- So the registry ships. FileRegistryService still runs and still must — a council
-- that UPGRADES gets new code, and the seed is not guaranteed to have been re-run
-- before the new code serves its first request. Both write the same rows from the
-- same list, in the same shape, so they cannot disagree.
--
-- WHAT IS IN HERE
-- -----------------------------------------------------------------------------
--   22 sub-object kinds, hanging off 7 files:
--     planning_application: 9 part(s) raised directly on the file
--     rate_assessment: 4 part(s) raised directly on the file
--     permit: 3 part(s) raised directly on the file
--     asset: 2 part(s) raised directly on the file
--     whs_incident: 1 part(s) raised directly on the file
--     purchase_order: 1 part(s) raised directly on the file
--     procurement_tender: 1 part(s) raised directly on the file
--   and 1 that is a part OF A PART — da_breach_notice under da_breach.
--     file_members walks breadth-first to depth 8 and file_of still resolves them
--     UP to the file, which is what makes an enforcement notice inherit the
--     development application's own disposal mapping rather than falling into a
--     register nothing can answer for.
--
-- Reference data, not demonstration data: no @demo fence, so a clean install gets
-- all of it. Idempotent — re-running changes nothing.
-- =============================================================================

-- --- 1. The parts -----------------------------------------------------------
-- Staged and applied set-based, in ONE statement, for the same reason
-- FileRegistryService uses one: a council must never see half a registry, which
-- is a file view missing a branch for as long as the gap lasts.
WITH incoming (child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr) AS (
  VALUES
    ('da_referral', 'property.da_referral', 'application_id', 'planning_application', 'Referral', 'Referral response', 'COALESCE(NULLIF(c.body_name, ''''), c.kind)'),
    ('da_submission', 'property.da_submission', 'application_id', 'planning_application', 'Submission', 'Submission', 'COALESCE(NULLIF(c.submitter_name, ''''), c.kind)'),
    ('da_inspection', 'property.da_inspection', 'application_id', 'planning_application', 'Inspection', 'Inspection report', 'COALESCE(NULLIF(c.inspection_type, ''''), ''Inspection'')'),
    ('da_condition', 'property.da_condition', 'application_id', 'planning_application', 'Condition', 'Condition', 'COALESCE(NULLIF(c.condition_number, ''''), NULLIF(c.title, ''''))'),
    ('da_checklist_item', 'property.da_checklist_item', 'application_id', 'planning_application', 'Lodgement requirement', 'Lodgement requirement', 'NULLIF(c.label, '''')'),
    ('da_appeal', 'property.da_appeal', 'application_id', 'planning_application', 'Appeal', 'Appeal', 'COALESCE(NULLIF(c.court_reference, ''''), c.appeal_type)'),
    ('da_breach', 'property.da_breach', 'application_id', 'planning_application', 'Breach', 'Compliance', 'COALESCE(NULLIF(c.breach_type, ''''), ''Breach'')'),
    ('da_breach_notice', 'property.da_breach_notice', 'breach_id', 'da_breach', 'Notice', 'Notice served', 'COALESCE(NULLIF(c.reference, ''''), c.notice_type)'),
    ('da_party', 'property.da_party', 'application_id', 'planning_application', 'Party', 'Party', 'COALESCE(NULLIF(c.name, ''''), c.role)'),
    ('da_fee', 'property.da_fee', 'application_id', 'planning_application', 'Fee', 'Fee', 'NULLIF(c.description, '''')'),
    ('permit_condition', 'property.permit_condition', 'permit_id', 'permit', 'Condition', 'Condition', 'NULLIF(c.condition_number::text, '''')'),
    ('permit_inspection', 'property.permit_inspection', 'permit_id', 'permit', 'Inspection', 'Inspection report', 'COALESCE(NULLIF(c.inspection_type, ''''), ''Inspection'')'),
    ('permit_fee', 'property.permit_fee', 'permit_id', 'permit', 'Fee', 'Fee', 'NULLIF(c.description, '''')'),
    ('rate_notice', 'property.rate_notice', 'assessment_id', 'rate_assessment', 'Rate notice', 'Rate notice', 'NULLIF(c.notice_number, '''')'),
    ('rate_dispute', 'property.rate_dispute', 'assessment_id', 'rate_assessment', 'Objection', 'Objection or dispute', 'COALESCE(NULLIF(c.dispute_type, ''''), ''Objection'')'),
    ('payment_arrangement', 'property.payment_arrangement', 'assessment_id', 'rate_assessment', 'Arrangement', 'Payment arrangement', 'COALESCE(NULLIF(c.reference, ''''), c.kind)'),
    ('recovery_action', 'property.recovery_action', 'assessment_id', 'rate_assessment', 'Recovery action', 'Recovery action', 'NULLIF(c.stage, '''')'),
    ('whs_action', 'property.whs_action', 'incident_id', 'whs_incident', 'Corrective action', 'Corrective action', 'NULLIF(c.title, '''')'),
    ('asset_component', 'property.asset_component', 'asset_id', 'asset', 'Component', 'Component', 'NULLIF(c.name, '''')'),
    ('asset_work_order', 'property.asset_work_order', 'asset_id', 'asset', 'Work order', 'Work order', 'NULLIF(c.wo_number, '''')'),
    ('goods_receipt', 'property.goods_receipt', 'po_id', 'purchase_order', 'Goods receipt', 'Delivery docket', 'COALESCE(NULLIF(c.docket_ref, ''''), c.grn_number)'),
    ('procurement_tender_response', 'property.procurement_tender_response', 'tender_id', 'procurement_tender', 'Tender response', 'Tender response', 'NULLIF(c.supplier_name, '''')')
),
upserted AS (
  INSERT INTO records.file_parent
         (child_entity, child_table, parent_id_col, parent_entity, label, part_label, part_name_expr, is_active)
  SELECT child_entity, child_table, parent_id_col, parent_entity, label, part_label,
         part_name_expr, true
    FROM incoming
  ON CONFLICT (child_entity) DO UPDATE
     SET child_table    = EXCLUDED.child_table,
         parent_id_col  = EXCLUDED.parent_id_col,
         parent_entity  = EXCLUDED.parent_entity,
         label          = EXCLUDED.label,
         part_label     = EXCLUDED.part_label,
         part_name_expr = EXCLUDED.part_name_expr,
         is_active      = true
  RETURNING child_entity
)
-- WITHDRAWN, NOT DELETED — the same rule FileRegistryService applies, and for the
-- same reason: a part removed from the code has documents attached under it in
-- some council's database. Deleting the row would orphan every one of them, and
-- they would appear on no file at all. is_active = false takes it out of the WALK
-- and leaves the row visible to anybody asking what happened; file_of then treats
-- those documents as their own file — still findable, still sentenced.
UPDATE records.file_parent p
   SET is_active = false
 WHERE p.is_active
   AND p.child_entity NOT IN (SELECT child_entity FROM incoming);

-- --- 2. Prove the registry actually landed -----------------------------------
-- A registry that arrived PARTLY is the one outcome worse than one that did not
-- arrive at all: the file view looks right and is missing a branch. run.js applies
-- each seed in its own transaction, so raising here rolls the whole thing back
-- rather than leaving a council with half a walk.
DO $verify$
DECLARE n_active int; n_bad int; bad text;
BEGIN
  SELECT count(*) INTO n_active FROM records.file_parent WHERE is_active;
  IF n_active <> 22 THEN
    RAISE EXCEPTION 'records.file_parent holds % active parts, expected 22 — a branch of the file walk is missing, and the documents on it would be on no file at all', n_active;
  END IF;
  -- Every part must name a table and a parent column that EXIST. A typo here is a
  -- walk that raises "column does not exist" the first time an officer opens a
  -- file, from inside a dynamic statement that names nothing they can act on.
  SELECT count(*), min(p.child_entity) INTO n_bad, bad
    FROM records.file_parent p
   WHERE p.is_active
     AND NOT EXISTS (
       SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema = split_part(p.child_table, '.', 1)
          AND c.table_name   = split_part(p.child_table, '.', 2)
          AND c.column_name  = p.parent_id_col);
  IF n_bad > 0 THEN
    RAISE EXCEPTION '% registered part(s), the first being %, name a table or parent column that does not exist — the file walk would fail the first time somebody opened a file', n_bad, bad;
  END IF;
END
$verify$;

