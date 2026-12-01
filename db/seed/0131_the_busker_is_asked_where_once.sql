-- ============================================================================
-- THE BUSKER IS ASKED WHERE ONCE.
--
-- Migration 0281 gave every permit type its own place question. Busking's is
-- "Where you would like to perform", hinted "The street or public place you have
-- in mind". Seed 0045 had ALSO configured a per-type field on that type,
-- "Preferred location" / "Where they intend to perform", so from 0281 onward an
-- applicant was asked the same thing twice in two different sets of words, one
-- of them optional. That is worse than either question alone, because nobody
-- filling it in can tell whether the difference is deliberate.
--
-- Seed 0045 no longer creates it. This removes it from an install that already
-- has it, UNDER TWO CONDITIONS, because deleting a configured field out from
-- under a council is not something a seed gets to do casually:
--
--   1. NOBODY HAS ANSWERED IT. If any permit's custom_data carries a
--      preferred_location key with a value, the field stays and the duplication
--      stays with it. Removing the question would orphan the answers, and an
--      answer somebody typed is worth more than a tidy form.
--   2. THE COUNCIL HAS NOT TOUCHED IT. Matched on the exact shipped label AND
--      the exact shipped help text, so a council that renamed it, re-hinted it
--      or made it required has said something about it and keeps it.
--
-- The hints on the other two busking fields are corrected in the same pass, and
-- for the same reason 0281 existed: "What the busker will perform" and "Tick if
-- the act uses amplified sound" are an officer being told about a third party.
-- They were written when every permit came over a counter. They are now put to
-- the busker, so they are in the second person. Again matched on the shipped
-- text, so a council's own wording is left alone.
-- ============================================================================

-- 1) The duplicate place question, where it is unanswered and unmodified.
DELETE FROM property.permit_type_field f
 USING property.permit_type t
 WHERE f.permit_type_id = t.id
   AND t.code = 'BUSKING'
   AND f.code = 'preferred_location'
   AND f.label = 'Preferred location'
   AND f.help_text = 'Where they intend to perform'
   -- …and the rest of the shipped row, so "the council has not touched it"
   -- means what the note above says. Matching on the label and the hint alone
   -- would still have removed a field a council had made required or reordered,
   -- which is an edit like any other.
   AND f.required = false
   AND f.sort_order = 30
   AND f.field_type = 'text'
   AND NOT EXISTS (
     SELECT 1 FROM property.permit p
      WHERE p.permit_type_id = t.id
        AND COALESCE(NULLIF(p.custom_data ->> 'preferred_location', ''), NULL) IS NOT NULL);

-- 2) The two hints that talk about the applicant instead of to them.
UPDATE property.permit_type_field f SET help_text = 'What you will perform'
 FROM property.permit_type t
 WHERE f.permit_type_id = t.id AND t.code = 'BUSKING'
   AND f.code = 'performance_type' AND f.help_text = 'What the busker will perform';

UPDATE property.permit_type_field f SET help_text = 'Tick if your act uses amplified sound'
 FROM property.permit_type t
 WHERE f.permit_type_id = t.id AND t.code = 'BUSKING'
   AND f.code = 'amplification' AND f.help_text = 'Tick if the act uses amplified sound';
