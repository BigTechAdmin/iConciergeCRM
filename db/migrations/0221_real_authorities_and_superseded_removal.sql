-- =============================================================================
-- 0221_real_authorities_and_superseded_removal.sql
--
-- THE REAL AUTHORITIES ARRIVE, AND A SUPERSEDED ONE LEAVES.
--
-- 0215–0219 built the model. This migration is what happens when the actual
-- published instruments are put through it: ten NSW State Archives authorities,
-- 1,491 schedule rows, 1,087 trigger legs and 1,472 classification entries,
-- transcribed verbatim. Three things in the real data did not fit, and the model
-- moves rather than the data being flattened to fit it.
--
-- -----------------------------------------------------------------------------
-- 1. A CLASS HAS A TITLE, AND 0215 HAD NOWHERE TO PUT IT
-- -----------------------------------------------------------------------------
-- `disposal.class` carried function_name, activity_name and description but no
-- NAME. Every published class has one — "Reviews of LGAs and ward boundaries",
-- "Provision of direct care and/or services" — and it is what a records officer
-- reads first, what appears on a file cover and what a destruction certificate
-- has to say. Folding it into `description` alongside the authority's scope note
-- would lose the distinction between the class's name and its several-hundred
-- word explanation of what falls inside it.
--
-- -----------------------------------------------------------------------------
-- 2. A MULTI-TRIGGER DESTROY CLASS COULD NOT BE STORED AT ALL
-- -----------------------------------------------------------------------------
-- This is a real, blocking contradiction between two migrations that were
-- written months apart, and it is worth stating plainly because the failure was
-- silent in code review and total at runtime.
--
--   0215:  CHECK (disposal_action <> 'destroy'
--                 OR retention_years IS NOT NULL OR requires_review)
--          — "a class that destroys must say WHEN".
--
--   0218:  sync_class_summary() sets retention_years = NULL and
--          trigger_code = 'multiple' for a class with more than one trigger,
--          deliberately, so that old code reading the summary columns gets NO
--          ANSWER rather than a confident, short, wrong one.
--
-- Together they make it impossible to store the 36 classes 0218 exists for: the
-- moment the summary is synced, the CHECK fails. The constraint is right about
-- its intent and wrong about its test — `trigger_code = 'multiple'` IS a class
-- saying when, in the only way a two-trigger class can. So the third arm is
-- added, and nothing else about the constraint changes. A destroy class with no
-- period, no review flag and no trigger set is still refused, which is the
-- failure the constraint was written to prevent.
--
-- Migration 0220 reached the same conclusion from the other direction and states
-- the same arm. It is restated here rather than left to 0220 because this
-- migration is what makes the 36 classes actually EXIST, and a schema change the
-- data depends on should not be an inference about the file next to it. Both
-- definitions are identical, both are DROP-then-ADD, and applying them in either
-- order leaves exactly one constraint.
--
-- -----------------------------------------------------------------------------
-- 3. THE TRIGGER VOCABULARY IS THE AUTHORITY'S, NOT OURS
-- -----------------------------------------------------------------------------
-- Seed 0096 invented twelve triggers from first principles — `property_sold`,
-- `employment_ended`, `person_25` and so on. They are plausible and they are not
-- what any published authority says. The real vocabulary is 20 user-defined date
-- names (Completed Date, Expiry Date, Date of Birth, Termination Date …) and 11
-- system fields (DateInactive, DateSuperseded, DateClosed …), and a records
-- officer must recognise the words on screen as the ones they already sentence
-- against. Seed 0096 now carries those; this migration removes the invented ones
-- from an install that already has them — but ONLY the ones nothing is using.
--
-- Four survive, and not by accident:
--   `created`, `registered`, `action_completed`  are named LITERALLY inside
--       disposal.trigger_auto_source() (migration 0220, and 0216 before it).
--       They are not invented retention rules; they are the three register
--       events LGERP can date WITHOUT ASKING ANYBODY, and deleting them would
--       silently stop trigger dates arriving on their own for every council
--       whose records were sentenced before the published authorities landed.
--   `never`  is the marker the loader and the phrase builder use for a class
--       from which no period ever runs. It is not a date and never was.
--
-- The authority's OWN names date themselves too — 'Completed Date' is the same
-- event as `action_completed`, 'DateCreated' the same as `created`. That mapping
-- lives in disposal.trigger_auto_source() in migration 0220, which is why it is
-- not repeated here.
--
-- -----------------------------------------------------------------------------
-- 4. REMOVING A SUPERSEDED AUTHORITY WITHOUT UNSENTENCING ANYTHING
-- -----------------------------------------------------------------------------
-- FA450 replaced the general authority for local government records on
-- 14 February 2025. The superseded one can no longer authorise a destruction,
-- and LGERP shipped it as an authority header so that a corpus sentenced under
-- it could be resentenced. Now that the real FA450 ships WITH ITS CLASSES, an
-- empty superseded header is not a migration aid — it is a second answer to
-- "what may this council destroy", and the wrong one.
--
-- So it goes. But a DELETE is not allowed to become an unsentencing:
--
--   disposal.record_sentence.class_id references disposal.class with no
--   ON DELETE action, so deleting a class that records point at would fail —
--   and forcing it through (ON DELETE SET NULL, or deleting the sentences) would
--   quietly turn "sentenced under a superseded authority, needs resentencing"
--   into "not sentenced at all", which is indistinguishable on every screen from
--   a record nobody has got to yet.
--
-- The rule below is therefore: if ANY record is sentenced under it, the
-- authority STAYS, every affected record is written to disposal.resentence_backlog
-- with what it is sentenced under, and its status is set so it cannot authorise
-- anything. Only when nothing is sentenced under it is it removed. A fresh
-- install has nothing sentenced under it and so ships without it at all.
--
-- Additive and idempotent. Forward-only, like every migration here.
-- =============================================================================

-- --- 1. What a class carries that 0215 had no column for --------------------
ALTER TABLE disposal.class
  /** The class's NAME, from the export's `Title`. Distinct from `description`,
   *  which is the authority's scope note and runs to several hundred words. */
  ADD COLUMN IF NOT EXISTS title text,
  /** The export's `Retain Style`. 1 = required as State archives.
   *
   *  STORED RATHER THAN DERIVED, and this is not tidiness. Across the ten
   *  authorities, 148 rows carry Retain Style 1 and 148 trigger legs say
   *  `Archived` — the totals agree exactly. The ROWS DO NOT: three GA28 classes
   *  are Retain Style 1 with no trigger at all, and three others are Retain
   *  Style 0 with an Archived trigger. Deriving either column from the other
   *  would silently rewrite six classes of a legal instrument, so both are kept
   *  and the disposal action is taken from the trigger, which is the operative
   *  part. */
  ADD COLUMN IF NOT EXISTS retain_style int,
  /** Empty in all 1,491 rows, and kept anyway: an authority that names the
   *  jurisdictions a State archive is retained in must not lose them silently
   *  the first time one does. */
  ADD COLUMN IF NOT EXISTS retain_jurisdictions text,
  /** The export's three remaining flags, verbatim. `agency_specific` marks a
   *  class the issuing agency added to a general authority; the other two are
   *  disposal-engine settings the source system carries. False on every row
   *  today — which is exactly why they must be stored rather than assumed. */
  ADD COLUMN IF NOT EXISTS agency_specific boolean,
  ADD COLUMN IF NOT EXISTS only_dispose_inactive boolean,
  ADD COLUMN IF NOT EXISTS ignore_blank_due_date boolean,
  /** SRNSW / SARANSW — who published this entry, from the export's `Source`. */
  ADD COLUMN IF NOT EXISTS source_publisher text,
  /** True where BTC shipped this class from the published authority, so an
   *  update can replace what nobody touched and leave a council's corrections
   *  alone. `council_edited` (0215) is the other half of the same rule. */
  ADD COLUMN IF NOT EXISTS is_shipped boolean NOT NULL DEFAULT false;

-- The classification side gets the same shipped/edited pair, for the same
-- reason: BTC ships the published scheme, a council may amend it, and an update
-- has to be able to tell the two apart without asking anybody.
ALTER TABLE disposal.classification
  ADD COLUMN IF NOT EXISTS is_shipped boolean NOT NULL DEFAULT false;

/* THE AUTHORITY'S OWN ROW IDENTITY, UNIQUE WHERE IT IS PRESENT.
 *
 * Two partial unique indexes rather than one composite UNIQUE, for the reason
 * 0219 gives and 0179, 0198 and 0214 gave before it: in PostgreSQL NULL does not
 * collide with itself, so `UNIQUE (authority_id, source_identifier)` would
 * accept any number of rows with no identifier and prove nothing about the ones
 * that have one. A class loaded by hand has no `Unique Identifier` and must not
 * be forced to invent one; a class that came from an export must not appear
 * twice under the same identifier, because that is what lets a re-export be
 * reconciled against what was loaded rather than matched on a title somebody
 * may have corrected.
 *
 * Verified against the real files: all 1,491 schedule identifiers and all 1,472
 * classification identifiers are distinct, globally — not merely within a file. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_class_source_identifier
    ON disposal.class (authority_id, source_identifier)
    WHERE source_identifier IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_classification_source_identifier
    ON disposal.classification (authority_id, source_identifier)
    WHERE source_identifier IS NOT NULL;

-- What a council's records manager actually browses: the tree of one authority.
CREATE INDEX IF NOT EXISTS idx_class_heading ON disposal.class (authority_id, class_no)
    WHERE NOT is_heading AND is_active;

-- --- 2. The authority row, and where its text came from ---------------------
ALTER TABLE disposal.authority
  /** From the root entry's `Active date range` — when the instrument itself came
   *  into force. A far-future end date in the export is the source system's "no
   *  end" sentinel and is read as NULL; see authority-file.ts. */
  ADD COLUMN IF NOT EXISTS active_from date,
  ADD COLUMN IF NOT EXISTS active_to date,
  /** The published file each half was transcribed from, so "where did this
   *  retention period come from" has an answer that is not "somebody typed it". */
  ADD COLUMN IF NOT EXISTS schedule_source_file text,
  ADD COLUMN IF NOT EXISTS classification_source_file text,
  /** Whether this council has amended the shipped instrument. A council MAY —
   *  they hold the delegation, not us — and an update must be able to tell an
   *  amended authority from an untouched one. */
  ADD COLUMN IF NOT EXISTS council_edited boolean NOT NULL DEFAULT false,
  /** The authority's own root entry identity (FA450-00.00's Unique Identifier). */
  ADD COLUMN IF NOT EXISTS source_identifier text;

-- --- 3. "A class that destroys must say WHEN" — now including a trigger set --
-- See heading 2 of the file comment. Without this arm, the 36 multi-trigger
-- classes — the child, patient and care-recipient ones — cannot be stored at
-- all, because sync_class_summary() nulls their summary period on purpose.
ALTER TABLE disposal.class DROP CONSTRAINT IF EXISTS class_destroy_needs_period_chk;
ALTER TABLE disposal.class ADD CONSTRAINT class_destroy_needs_period_chk CHECK (
  disposal_action <> 'destroy'
  OR retention_years IS NOT NULL
  OR requires_review
  OR trigger_code = 'multiple');

-- --- 4. The resentencing backlog, so a removal is never an unsentencing -----
/**
 * Records that were sentenced under an authority LGERP has removed.
 *
 * This table is the difference between "we withdrew a superseded authority" and
 * "we quietly unsentenced four thousand records". It is written BEFORE anything
 * is deleted, it keeps the authority number and class number as TEXT (the class
 * row may be gone by the time anybody reads it), and it is never cleared
 * automatically — a row leaves when somebody resentences the record it names.
 *
 * On a fresh install it is empty and stays empty, because nothing was ever
 * sentenced under a shipped-empty authority header.
 */
CREATE TABLE IF NOT EXISTS disposal.resentence_backlog (
  blob_table       text NOT NULL,
  blob_column      text NOT NULL,
  row_id           uuid NOT NULL,
  from_authority   text NOT NULL,
  from_class_no    text,
  from_class_title text,
  reason           text NOT NULL,
  noticed_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blob_table, blob_column, row_id, from_authority)
);
COMMENT ON TABLE disposal.resentence_backlog IS
  'Records still sentenced under an authority that has been superseded or removed. Written before any authority is deleted so that a removal can never become a silent unsentencing — a record here is sentenced under something that can no longer authorise a destruction, and a person has to move it.';

-- --- 5. Removing the superseded local-government general authority ----------
/**
 * It was shipped by seed 0096 as an empty header while FA450's classes had to be
 * loaded by hand. FA450 now ships complete, so the empty header is a second
 * answer to "what may this council destroy" and the wrong one. The council's
 * records specialist has asked for it to be gone.
 *
 * The three-step rule, in order, and the order is the safety property:
 *   (a) write every record sentenced under it to the backlog;
 *   (b) if there were any, KEEP the authority — withdrawn, so it authorises
 *       nothing — and stop. Nothing is unsentenced and nothing is destroyed;
 *   (c) otherwise remove its classes, its mapping table entries and the
 *       authority row.
 *
 * `is_shipped` is checked as well as the number: a council that has created an
 * authority of their own with the same reference — perfectly possible, they hold
 * the delegation — must not have it deleted by an upgrade.
 */
DO $$
DECLARE
  v_auth uuid;
  v_used int;
BEGIN
  SELECT id INTO v_auth
    FROM disposal.authority
   WHERE upper(number) = 'GA39' AND is_shipped
   LIMIT 1;
  IF v_auth IS NULL THEN
    RETURN;                                  -- fresh install, or already removed
  END IF;

  INSERT INTO disposal.resentence_backlog
    (blob_table, blob_column, row_id, from_authority, from_class_no, from_class_title, reason)
  SELECT s.blob_table, s.blob_column, s.row_id, a.number, c.class_no, COALESCE(c.title, c.description),
         'Sentenced under a superseded authority that LGERP no longer ships. It cannot authorise a destruction. '
         || 'Resentence the record under the authority that replaced it before it can fall due.'
    FROM disposal.record_sentence s
    JOIN disposal.class c     ON c.id = s.class_id
    JOIN disposal.authority a ON a.id = c.authority_id
   WHERE c.authority_id = v_auth
  ON CONFLICT DO NOTHING;

  SELECT count(*) INTO v_used
    FROM disposal.record_sentence s
    JOIN disposal.class c ON c.id = s.class_id
   WHERE c.authority_id = v_auth;

  IF v_used > 0 THEN
    -- Kept, withdrawn, and named in the backlog. A withdrawn authority blocks
    -- disposal under it (authority.service.ts, disposal.sentence_state), so the
    -- records are frozen rather than freed.
    UPDATE disposal.authority
       SET status = 'withdrawn',
           class_load_state = 'not_loaded',
           note = 'Superseded and withdrawn. It can no longer authorise a destruction. '
                  || v_used || ' record(s) are still sentenced under it and are listed in the resentencing backlog; '
                  || 'this authority is kept only until they have been resentenced.',
           updated_at = now()
     WHERE id = v_auth;
    RAISE WARNING
      'disposal: % record(s) are still sentenced under the superseded authority GA39. It has been WITHDRAWN rather than removed, and every affected record is listed in disposal.resentence_backlog. Resentence them, then the authority can be deleted.',
      v_used;
    RETURN;
  END IF;

  -- Nothing points at it. Take the mapping entries first (they are keyed by
  -- text, so no foreign key would have stopped them being orphaned), then the
  -- classes, then the authority.
  DELETE FROM disposal.class_map WHERE upper(from_authority) = 'GA39' OR upper(to_authority) = 'GA39';
  DELETE FROM disposal.class WHERE authority_id = v_auth;
  DELETE FROM disposal.authority WHERE id = v_auth;
END $$;

-- --- 6. Retiring the invented trigger vocabulary ----------------------------
/**
 * The eight codes that were neither an authority's word nor a wired register
 * event. See heading 3 of the file comment for why `created`, `registered`,
 * `action_completed` and `never` are not in this list.
 *
 * A code IN USE is never deleted. A trigger code on a class or a sentence is how
 * a record says what its retention runs from; deleting the vocabulary row under
 * it would leave the class reading "7 years" with no end to the sentence, on
 * screen, with nothing to say what happened. Where one is still in use it is
 * relabelled instead, so a records officer can see it is not part of any
 * published authority and resentence away from it.
 */
DO $$
DECLARE
  v_code text;
  v_used int;
BEGIN
  FOREACH v_code IN ARRAY ARRAY[
    'last_action', 'file_closed', 'superseded', 'property_sold',
    'asset_disposed', 'employment_ended', 'person_25', 'admin_use_ceases'
  ] LOOP
    SELECT count(*) INTO v_used FROM (
      SELECT 1 FROM disposal.class          WHERE trigger_code = v_code
      UNION ALL
      SELECT 1 FROM disposal.record_sentence WHERE trigger_code = v_code
    ) u;
    IF v_used = 0 THEN
      DELETE FROM disposal.trigger_kind WHERE code = v_code;
    ELSE
      UPDATE disposal.trigger_kind
         SET description = 'NOT PART OF ANY PUBLISHED AUTHORITY. This trigger was written by LGERP before the real '
                         || 'authorities were loaded, and the ten NSW authorities use their own vocabulary instead '
                         || '(Completed Date, Expiry Date, DateInactive, DateSuperseded …). It is kept only because '
                         || v_used || ' class(es) or sentence(s) still use it. Resentence them onto a class of a '
                         || 'published authority, and it will be removed by the next update.',
             is_builtin = false
       WHERE code = v_code;
    END IF;
  END LOOP;
END $$;

COMMENT ON COLUMN disposal.class.retain_style IS
  'The export''s Retain Style, verbatim: 1 = required as State archives. Stored rather than derived — across the ten shipped authorities its total agrees exactly with the count of Archived triggers (148 each) but SIX individual rows disagree, so deriving either from the other would rewrite a legal instrument.';
COMMENT ON COLUMN disposal.class.title IS
  'The class''s name as published — what a records officer reads first and what a destruction certificate has to say. Distinct from description, which is the authority''s scope note.';
