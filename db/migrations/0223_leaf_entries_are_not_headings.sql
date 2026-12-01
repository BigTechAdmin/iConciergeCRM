-- =============================================================================
-- 0223_leaf_entries_are_not_headings.sql
--
-- "NO TRIGGER" IS NOT THE SAME AS "NOT A DISPOSAL CLASS", AND THREE STATE
-- ARCHIVE CLASSES WERE LOST TO THE DIFFERENCE.
--
-- The authority loader marked every entry with no disposal trigger as a HEADING
-- (`is_heading`, `retain_in_agency`), on the reasonable assumption that a
-- function or activity node is exactly the thing that carries no trigger. In the
-- ten NSW authorities as issued, 443 rows carry no trigger — and the assumption
-- holds for 426 of them, which have children.
--
-- Seventeen do not. They are ORDINARY LEAF ENTRIES that simply express their
-- retention in prose rather than as a computable period, and three of those
-- carry `Retain Style = 1`:
--
--     GA28-01.00.03      Required as State archives
--     GA28-10.13.01      Required as State archives
--     GA28-15.14.03      Required as State archives
--
-- Filed as headings, nothing could ever be sentenced to them — so records the
-- authority requires to be kept as State archives had nowhere to be sentenced,
-- and would instead fall through to whatever default their register carried.
-- The failure is quiet and it points the wrong way: a class that means "keep
-- this for ever" became a class that could not be chosen.
--
-- THE CORRECTED RULE: a heading is an entry that HAS CHILDREN. Structural, and a
-- fact about the authority's own tree rather than an inference from what the
-- entry does or does not compute.
--
-- WHAT THE SEVENTEEN BECOME, AND WHY BOTH ANSWERS ARE SAFE
-- -----------------------------------------------------------------------------
--   • Retain Style 1  ->  'required_as_state_archive'. Never destroyed, no due
--     date to compute, and now selectable — which is the entire point.
--   • Retain Style 0  ->  'retain_in_agency' AND `requires_review = true`. The
--     authority's instruction for these is a sentence a person must read ("retain
--     in accordance with the relevant legislative requirements"), not an
--     arithmetic one. `requires_review` means they appear on the review list and
--     CANNOT fall due on their own — see disposal.sentence_state.
--
-- Neither can be destroyed automatically. The correction only ever makes a class
-- selectable; it never makes a record destroyable.
--
-- Data-driven: keyed on having children and on `retain_style` as exported, not
-- on a list of class numbers, so the same correction applies to an authority a
-- council loads next year.
--
-- Additive and idempotent.
-- =============================================================================

-- The heading rule was previously enforced as "a heading may only be
-- retain_in_agency". That stays true; what changes is which rows are headings.
ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_heading_not_actionable_chk;

-- --- 1. A heading is an entry with children ---------------------------------
UPDATE disposal.class c
   SET is_heading = EXISTS (
         SELECT 1 FROM disposal.class k
          WHERE k.authority_id = c.authority_id
            AND k.parent_class_no = c.class_no),
       updated_at = now()
 WHERE c.is_heading IS DISTINCT FROM EXISTS (
         SELECT 1 FROM disposal.class k
          WHERE k.authority_id = c.authority_id
            AND k.parent_class_no = c.class_no);

-- --- 2. The leaves that are now selectable again ----------------------------
-- Required as State archives: never destroyed, nothing to compute, choosable.
UPDATE disposal.class c
   SET disposal_action = 'required_as_state_archive',
       requires_review = false,
       updated_at = now()
 WHERE NOT c.is_heading
   AND c.retain_style = 1
   AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
   AND c.disposal_action <> 'required_as_state_archive';

-- Everything else with no computable period: a person reads the instruction.
-- `requires_review` is what stops these ever falling due by themselves.
UPDATE disposal.class c
   SET disposal_action = 'retain_in_agency',
       requires_review = true,
       updated_at = now()
 WHERE NOT c.is_heading
   AND COALESCE(c.retain_style, 0) <> 1
   AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
   AND NOT c.requires_review;

-- --- 3. Re-assert the rule, now that the rows agree with it -----------------
ALTER TABLE disposal.class ADD CONSTRAINT class_heading_not_actionable_chk
  CHECK (NOT is_heading OR disposal_action = 'retain_in_agency');

-- A class with no trigger must never be able to fall due silently. Belt and
-- braces with disposal.sentence_state, which already refuses to make a
-- requires_review class due: this stops such a class being SAVED as a plain
-- 'destroy' with no period in the first place.
ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_no_trigger_not_destroy_chk;
ALTER TABLE disposal.class ADD CONSTRAINT class_no_trigger_not_destroy_chk
  CHECK (disposal_action <> 'destroy' OR requires_review OR retention_years IS NOT NULL
         OR trigger_code = 'multiple');

COMMENT ON COLUMN disposal.class.is_heading IS
  'A structural node in the authority''s own tree — an entry that HAS CHILDREN. Deliberately not inferred from "carries no trigger": 17 of the 443 triggerless entries in the ten NSW authorities are ordinary leaf entries, and three of those are Required as State archives, which as headings could not be sentenced to at all.';
