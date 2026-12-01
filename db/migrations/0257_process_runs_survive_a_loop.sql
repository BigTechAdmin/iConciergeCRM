/* =============================================================================
 * PROCESS MAPPING - a run survives a rework loop, and a map cannot hold a
 * negative number.
 *
 * Idempotent, and run twice against a migrated database to prove it.
 *
 * ========================= WHAT WENT WRONG, EXACTLY ==========================
 *
 * 0256 gave a run ONE ROW PER STEP. That is right for a map that runs straight
 * through and wrong for every council process that has ever existed, because
 * the shipped development-application map loops: "is it complete?" answers no,
 * the application goes back for more information, and step 2 happens a second
 * time. A step that happens twice had nowhere to be recorded, so the run
 * reached the loop, found the row for step 2 already `completed`, activated
 * nothing, and sat at `running` with no active step for ever. Nothing could
 * advance it and nothing reported it as stuck: the overdue list only reads
 * ACTIVE steps, so a development application would simply have stopped being
 * anywhere, silently, on the product's own demonstration data.
 *
 * Two things are added here, and the service does the rest:
 *
 *   visit_count    how many times the run has been through this step. The row
 *                  keeps describing the step's CURRENT state, which is what
 *                  every screen wants, and a second visit resets it to active.
 *
 *   instance_step_event
 *                  one row per completion, so the first pass through a step is
 *                  not overwritten by the second. Without it, re-activating a
 *                  step would erase who did it last time and which way the
 *                  decision went, which on a records process is the evidence.
 *
 * ====================== AND WHY THERE ARE NOW CHECKS =========================
 *
 * 0256 let a step carry -500 minutes of work. Nothing rejected it, and it flowed
 * straight into the service-review headline: one step at -100,000 minutes
 * produced a claimed saving of 6.67 million hours a year. A figure a council
 * would put in front of its executive should not be reachable by a typo, so the
 * bound is in the database as well as in the service.
 * ===========================================================================*/

/* ---------------------------------------------------------------------------
 * 1. A STEP CAN HAPPEN MORE THAN ONCE
 * ------------------------------------------------------------------------- */
ALTER TABLE process.instance_step
  ADD COLUMN IF NOT EXISTS visit_count integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS process.instance_step_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_step_id uuid NOT NULL REFERENCES process.instance_step(id) ON DELETE CASCADE,
  /** Which pass through the step this was. 1 for the first. */
  visit            integer NOT NULL,
  /** What happened on that pass: completed, or skipped when the run went
   *  another way and later closed this branch. */
  status           text NOT NULL,
  outcome          text,
  notes            text,
  completed_by     uuid,
  completed_at     timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT instance_step_event_status_chk CHECK (status IN ('completed','skipped')),
  CONSTRAINT instance_step_event_visit_chk  CHECK (visit > 0),
  CONSTRAINT instance_step_event_unique     UNIQUE (instance_step_id, visit)
);
CREATE INDEX IF NOT EXISTS idx_instance_step_event_step
  ON process.instance_step_event(instance_step_id, visit);

/* ---------------------------------------------------------------------------
 * 2. NUMBERS THAT CANNOT BE NEGATIVE
 *
 * Existing rows are cleaned to NULL first, so the constraint can be added
 * VALIDATED rather than left NOT VALID for ever. A NULL here means "not
 * estimated", which is what a negative duration always actually was.
 * ------------------------------------------------------------------------- */
UPDATE process.step SET work_minutes    = NULL WHERE work_minutes    < 0;
UPDATE process.step SET elapsed_minutes = NULL WHERE elapsed_minutes < 0;
UPDATE process.step SET approval_limit  = NULL WHERE approval_limit  < 0;
UPDATE process.process
   SET volume_per_year = NULL WHERE volume_per_year < 0;
UPDATE process.process SET mtpd_hours    = NULL WHERE mtpd_hours    < 0;
UPDATE process.process SET rto_hours     = NULL WHERE rto_hours     < 0;
UPDATE process.process SET rpo_hours     = NULL WHERE rpo_hours     < 0;
UPDATE process.process SET minimum_staff = NULL WHERE minimum_staff < 0;
UPDATE process.dependency SET tolerance_hours = NULL WHERE tolerance_hours < 0;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('step',       'step_work_minutes_chk',    'work_minutes >= 0'),
      ('step',       'step_elapsed_minutes_chk', 'elapsed_minutes >= 0'),
      ('step',       'step_approval_limit_chk',  'approval_limit >= 0'),
      ('process',    'process_volume_chk',       'volume_per_year >= 0'),
      ('process',    'process_mtpd_chk',         'mtpd_hours >= 0'),
      ('process',    'process_rto_chk',          'rto_hours >= 0'),
      ('process',    'process_rpo_chk',          'rpo_hours >= 0'),
      ('process',    'process_min_staff_chk',    'minimum_staff >= 0'),
      ('dependency', 'dependency_tolerance_chk', 'tolerance_hours >= 0')
    ) AS v(tbl, name, expr)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = r.name) THEN
      EXECUTE format('ALTER TABLE process.%I ADD CONSTRAINT %I CHECK (%s)', r.tbl, r.name, r.expr);
    END IF;
  END LOOP;
END $$;

/* ---------------------------------------------------------------------------
 * 3. A PUBLISHED MAP KEEPS THE NAME OF WHO APPROVED
 *
 * approver_position_id and lane.position_id are ON DELETE SET NULL, which is
 * right for the org chart and wrong for a published map: deleting a position
 * quietly edited a version nobody was allowed to edit, and the delegation
 * screen then reported the step as having no approver at all rather than as
 * naming a position that no longer exists.
 *
 * The title is therefore snapshotted beside the link. The link still drives the
 * delegation check while the position exists; the text is what survives it, so
 * a map published in 2026 still says who signed in 2026.
 * ------------------------------------------------------------------------- */
ALTER TABLE process.step ADD COLUMN IF NOT EXISTS approver_position_title text;
ALTER TABLE process.lane ADD COLUMN IF NOT EXISTS position_title text;

UPDATE process.step s
   SET approver_position_title = p.title
  FROM property.position p
 WHERE p.id = s.approver_position_id AND s.approver_position_title IS NULL;

UPDATE process.lane l
   SET position_title = p.title
  FROM property.position p
 WHERE p.id = l.position_id AND l.position_title IS NULL;
