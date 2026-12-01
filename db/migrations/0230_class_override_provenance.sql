-- =============================================================================
-- 0230_class_override_provenance.sql
--
-- WHAT THE AUTHORITY SAID, KEPT BESIDE WHAT THE COUNCIL CHANGED IT TO.
--
-- 0215 gave `disposal.class` two columns for the override rule — `council_edited`
-- and `shipped_fingerprint` — and stated the rule they exist for: an update of a
-- published authority must REPLACE the rows nobody touched and LEAVE the
-- council's own corrections alone. Both columns were still empty of meaning:
-- nothing wrote a fingerprint, and the loader overwrote every row it was given,
-- council correction or not.
--
-- Two things were missing, and they are different things.
--
--  1. THE DECISION. Whether to overwrite a row on a re-load. `council_edited`
--     already carries it; what was absent was any code that read it. That is
--     fixed in apps/api/src/disposal/authority-write.ts, which is now the one
--     place a class is written by a load.
--
--  2. THE EVIDENCE. Editing a shipped class is an OVERRIDE OF A LEGAL
--     INSTRUMENT. A records officer looking at FA450-01.02 six months later has
--     to be able to see three things: what State Archives published, what this
--     council changed it to, and who did it. Without the first of those the
--     screen can only show the current values, which read exactly like the
--     published ones — an amendment nobody can see is an amendment nobody can
--     check, and at audit "we corrected that class" and "that class arrived
--     wrong" are not the same answer.
--
-- So the published values are kept AS A SNAPSHOT taken at load time, and the
-- edit is signed. The snapshot is not a second copy of the class that anything
-- computes from: nothing sentences against it, nothing falls due from it. It is
-- evidence, and it is only ever written by a load.
--
-- WHY A FUNCTION RATHER THAN A COLUMN LIST IN THE LOADER
-- -----------------------------------------------------------------------------
-- The snapshot is built by `disposal.class_published_json`, in the database, and
-- both writers use it: the seed that backfills the ten shipped authorities, and
-- the loader that writes a council's own. Had the loader composed its own JSON,
-- the shape of a shipped snapshot and the shape of a loaded one would differ,
-- every shipped class would compare as CHANGED against its own export, and the
-- first thing a council saw on re-loading FA450 unchanged would be "122 classes
-- changed" — which is the sort of noise that teaches somebody to click through a
-- preview without reading it.
--
-- Additive and idempotent.
-- =============================================================================

ALTER TABLE disposal.class
  /**
   * The class exactly as the load wrote it — the authority's own values, before
   * any council correction. NULL on a class a council created by hand, which is
   * correct: there is no published version of it to differ from.
   */
  ADD COLUMN IF NOT EXISTS shipped_snapshot jsonb,
  /** Who overrode the published class, and when. NULL until somebody does. */
  ADD COLUMN IF NOT EXISTS edited_by uuid REFERENCES platform.app_user(id),
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

-- Finding the classes a council has overridden is a screen ("2 of 122 edited
-- here"), so it is an index rather than a scan of every class of every
-- authority. Partial, because the answer is almost always "none of them".
CREATE INDEX IF NOT EXISTS idx_class_council_edited
  ON disposal.class (authority_id) WHERE council_edited;

/**
 * THE PUBLISHED VALUES OF ONE CLASS, AS ONE OBJECT.
 *
 * Everything a State Archives schedule row carries and nothing this council
 * decided — no `council_edited`, no `is_active`, no timestamps. Two callers use
 * it and they must agree to the byte:
 *
 *   • the loader, which writes it the moment it writes the class, so a later
 *     load can say what the previous one put there;
 *   • the preview, which compares the file in front of the operator against
 *     what is already in the register and reports new / changed / unchanged.
 *
 * The trigger legs are included with their RAW field and name — `trigger_field`
 * and `user_date_name`, not the rendered phrase — because this is a
 * transcription of a legal instrument, and a phrase is something we compose.
 */
CREATE OR REPLACE FUNCTION disposal.class_published_json(p_class_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
           'classNo',          c.class_no,
           'title',            c.title,
           'description',      c.description,
           'retentionNote',    c.retention_note,
           'disposalAction',   c.disposal_action,
           'requiresReview',   c.requires_review,
           'isHeading',        c.is_heading,
           'useEarliest',      c.use_earliest,
           'retentionYears',   c.retention_years,
           'triggerCode',      c.trigger_code,
           'retainStyle',      c.retain_style,
           'parentClassNo',    c.parent_class_no,
           'activeFrom',       c.active_from,
           'activeTo',         c.active_to,
           'sourceIdentifier', c.source_identifier,
           'triggers', (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'seq',    t.seq,
                      'action', t.action,
                      'years',  t.years,
                      'months', t.months,
                      'field',  t.trigger_field,
                      'name',   t.user_date_name
                    ) ORDER BY t.seq), '[]'::jsonb)
               FROM disposal.class_trigger t WHERE t.class_id = c.id))
    FROM disposal.class c WHERE c.id = p_class_id
$$;

/**
 * THE CLASSES ALREADY IN THE REGISTER, SNAPSHOTTED WHERE THEY HAVE NEVER BEEN
 * TOUCHED.
 *
 * For a council upgrading into this migration: the ten published authorities
 * loaded in seed 0098 are, by definition, exactly as State Archives issued them
 * — nobody has edited them, because until now editing marked `council_edited`
 * and nothing else. So their current values ARE their published values and can
 * be recorded as such.
 *
 * A class the council HAS edited is left with a NULL snapshot rather than
 * having its edited values recorded as though the authority had said them. A
 * missing record of the published wording is honest; a wrong one is worse than
 * nothing, because it would be read as evidence.
 *
 * On a fresh install this updates nothing — migrations run before seeds, so
 * there are no classes yet. Seed 0100 does the same thing after 0098 has loaded
 * them, and both are guarded on `shipped_snapshot IS NULL` so neither can undo
 * or repeat the other.
 */
UPDATE disposal.class c
   SET shipped_snapshot = disposal.class_published_json(c.id),
       shipped_fingerprint = md5(disposal.class_published_json(c.id)::text)
 WHERE c.shipped_snapshot IS NULL
   AND NOT c.council_edited;

COMMENT ON COLUMN disposal.class.shipped_snapshot IS
  'The class exactly as the load wrote it — the authority''s own values, before any council correction. Evidence only: nothing sentences against it. NULL on a class the council created by hand, because there is no published version of it to differ from.';
COMMENT ON FUNCTION disposal.class_published_json(uuid) IS
  'The published values of one class as a single object, used both to record what a load wrote and to decide whether a re-load would change anything. One shape, so a shipped class does not compare as changed against its own export.';
