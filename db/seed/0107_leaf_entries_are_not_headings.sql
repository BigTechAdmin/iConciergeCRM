-- =============================================================================
-- 0107_leaf_entries_are_not_headings.sql
--
-- MIGRATION 0223'S CORRECTION, WHERE A FRESH INSTALL CAN ACTUALLY RECEIVE IT.
--
-- 0223 undoes a trap in the authority loader: it inferred "this is a heading"
-- from the ABSENCE of a disposal trigger, which misfiled 17 ordinary leaf
-- entries of the ten published authorities. Three of the seventeen carry
-- Retain Style 1:
--
--     GA28-01.00.03      Required as State archives
--     GA28-10.13.01      Required as State archives
--     GA28-15.14.03      Required as State archives
--
-- Filed as headings, nothing can be sentenced to them, so records the authority
-- requires to be kept AS STATE ARCHIVES had nowhere to be sentenced and fell
-- through to whatever default their register carried. 0223's corrected rule is
-- structural: a heading is an entry that HAS CHILDREN.
--
-- WHY THE SAME CORRECTION HAS TO RUN AGAIN, HERE
-- -----------------------------------------------------------------------------
-- 0223 is a MIGRATION and the 1,491 classes arrive in a SEED, and migrations run
-- before seeds. On a fresh install 0223 ran against an empty disposal.class and
-- did nothing; seed 0098 then loaded the classes afterwards, carrying whatever
-- the loader of the day wrote. Every council that installed from such a build
-- has the three State archive classes unreachable to this day, and a corrected
-- 0098 does not reach them either: seeds are tracked by filename and never run
-- twice. This file is a new filename, so it does.
--
-- Seed 0100 exists for exactly this reason against migration 0230, and 0224
-- folds its backfill into disposal.resolve_classifications() which the seed
-- calls. 0223 is the one place the pattern was missed.
--
-- WHAT THE SEVENTEEN BECOME, AND WHY BOTH ANSWERS ARE SAFE
-- -----------------------------------------------------------------------------
--   • Retain Style 1  ->  'required_as_state_archive'. Never destroyed, no due
--     date to compute, and now selectable, which is the entire point.
--   • Retain Style 0  ->  'retain_in_agency' AND `requires_review = true`. Their
--     instruction is a sentence a person must read ("retain in accordance with
--     the relevant legislative requirements"), not an arithmetic one, and
--     `requires_review` is what stops such a class ever falling due on its own.
--     See disposal.sentence_state.
--
-- Neither can be destroyed automatically. This correction only ever makes a
-- class SELECTABLE; it never makes a record DESTROYABLE.
--
-- WHY IT IS SCOPED TO THE SHIPPED AUTHORITIES
-- -----------------------------------------------------------------------------
-- 0223's step 1 sets `is_heading` from the tree, its step 2 repairs only rows
-- that are NOT headings, and `class_heading_not_actionable_chk` then requires
-- every heading to be retain_in_agency. Nothing in that sequence normalises a
-- class that step 1 has just PROMOTED into a heading while it still carries
-- 'destroy', and the old loader produces exactly that shape for a class that
-- has both children and a trigger.
--
-- In the ten published authorities no such class exists: 0 of the 1,491 rows
-- have both children and a disposal instruction, which is why 0223 never failed.
-- Scoping to `a.is_shipped` keeps it that way, and the fourth statement that
-- would otherwise be needed is deliberately NOT written: an UPDATE setting
-- `disposal_action = 'retain_in_agency'` wherever a promotion collides with the
-- constraint would quietly rewrite a published destruction instruction into a
-- retention, in a seed, with nothing on any screen to say so. The check below
-- RAISES instead and names the class, so a reissued authority that really does
-- put children under a disposal class is looked at by a person.
--
-- An authority a COUNCIL loaded is out of scope for a better reason: 0223
-- already corrected it in place on their database, and the loader that would
-- reintroduce it is fixed at the parser (apps/api/src/disposal/authority-file.ts).
--
-- Idempotent, additive, and a no-op on a database that is already correct.
-- =============================================================================

-- --- 0. A promotion this correction must never make silently ----------------
-- See the header. A shipped class with children AND a disposal instruction
-- cannot be turned into a heading without contradicting
-- class_heading_not_actionable_chk, and the honest answer is to stop and say
-- which class, not to overwrite what the authority says happens to the records.
DO $guard$
DECLARE bad text;
BEGIN
  SELECT string_agg(c.class_no, ', ' ORDER BY c.class_no) INTO bad
    FROM disposal.class c
    JOIN disposal.authority a ON a.id = c.authority_id
   WHERE a.is_shipped
     AND c.disposal_action <> 'retain_in_agency'
     AND EXISTS (SELECT 1 FROM disposal.class k
                  WHERE k.authority_id = c.authority_id AND k.parent_class_no = c.class_no);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'disposal: % has children and also says what happens to the records. A heading may only be retain_in_agency, and a seed must not decide which of the two the authority meant.', bad;
  END IF;
END
$guard$;

-- --- 1. A heading is an entry with children ---------------------------------
-- Not fenced on `council_edited`: `is_heading` is a fact about the authority's
-- own tree and no screen in LGERP writes it, so there is no council decision
-- here to overwrite.
UPDATE disposal.class c
   SET is_heading = EXISTS (
         SELECT 1 FROM disposal.class k
          WHERE k.authority_id = c.authority_id
            AND k.parent_class_no = c.class_no),
       updated_at = now()
  FROM disposal.authority a
 WHERE a.id = c.authority_id
   AND a.is_shipped
   AND c.is_heading IS DISTINCT FROM EXISTS (
         SELECT 1 FROM disposal.class k
          WHERE k.authority_id = c.authority_id
            AND k.parent_class_no = c.class_no);

-- --- 2. The leaves that are now selectable again ----------------------------
-- Required as State archives: never destroyed, nothing to compute, choosable.
--
-- Steps 2 and 3 ARE fenced on `council_edited`, where 0223 was not. 0223 ran
-- during an upgrade of a build that had only just shipped these classes, so
-- nobody could yet have corrected one. This file runs on councils that have had
-- the register for a year, and a seed that reverts a records officer's own
-- amendment of a legal instrument is the failure seed 0098 fences every one of
-- its upserts against.
UPDATE disposal.class c
   SET disposal_action = 'required_as_state_archive',
       requires_review = false,
       updated_at = now()
  FROM disposal.authority a
 WHERE a.id = c.authority_id
   AND a.is_shipped
   AND NOT c.council_edited
   AND NOT c.is_heading
   AND c.retain_style = 1
   AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
   AND c.disposal_action <> 'required_as_state_archive';

-- Everything else with no computable period: a person reads the instruction.
UPDATE disposal.class c
   SET disposal_action = 'retain_in_agency',
       requires_review = true,
       updated_at = now()
  FROM disposal.authority a
 WHERE a.id = c.authority_id
   AND a.is_shipped
   AND NOT c.council_edited
   AND NOT c.is_heading
   AND COALESCE(c.retain_style, 0) <> 1
   AND NOT EXISTS (SELECT 1 FROM disposal.class_trigger t WHERE t.class_id = c.id)
   AND NOT c.requires_review;

-- --- 3. Prove it, and say the number out loud -------------------------------
-- 426, not 443. 443 was the count of rows carrying no disposal trigger, which is
-- what the old rule mistook for a heading; 426 is the count of rows that have
-- children. The assertion is stated in BOTH places it can be wrong (seed 0098
-- checks it the moment the classes land, and this file checks it after the
-- correction), because a seed that silently accepts either count is worse than
-- one that is wrong.
--
-- run.js applies each seed in its own transaction, so raising here rolls the
-- whole file back rather than leaving half a correction applied.
DO $verify$
DECLARE n_head int; n_arch int; missing text;
BEGIN
  /* NSW authorities only once there are others (migration 0341 adds the
     column and the WA authority); a database upgraded from before 0341 runs
     this file without the column, and every shipped authority is NSW then. */
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='disposal' AND table_name='authority' AND column_name='jurisdiction') THEN
    EXECUTE $q$SELECT count(*) FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
               WHERE a.is_shipped AND COALESCE(a.jurisdiction, 'NSW') = 'NSW' AND c.is_heading$q$ INTO n_head;
  ELSE
    SELECT count(*) INTO n_head FROM disposal.class c
      JOIN disposal.authority a ON a.id = c.authority_id
     WHERE a.is_shipped AND c.is_heading;
  END IF;
  IF n_head <> 426 THEN
    RAISE EXCEPTION 'disposal: % headings among the shipped authorities, expected 426. A heading is an entry that has children, and a leaf filed as one cannot be sentenced to at all', n_head;
  END IF;

  -- The property the defect actually broke. A heading count is only a proxy for
  -- it: what matters is that a records officer can choose these three.
  SELECT string_agg(x.class_no, ', ' ORDER BY x.class_no) INTO missing
    FROM (VALUES ('GA28-01.00.03'), ('GA28-10.13.01'), ('GA28-15.14.03')) AS x(class_no)
   WHERE NOT EXISTS (
     SELECT 1 FROM disposal.class c
       JOIN disposal.authority a ON a.id = c.authority_id
      WHERE a.is_shipped AND upper(c.class_no) = upper(x.class_no)
        AND c.is_active AND NOT c.is_heading
        AND (c.disposal_action = 'required_as_state_archive' OR c.council_edited));
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'disposal: % is Required as State archives and cannot be sentenced to. Records the authority requires to be kept for ever would fall through to whatever default their register carries.', missing;
  END IF;

  SELECT count(*) INTO n_arch FROM disposal.class c
    JOIN disposal.authority a ON a.id = c.authority_id
   WHERE a.is_shipped AND c.disposal_action = 'required_as_state_archive';
  IF n_arch < 148 THEN
    RAISE EXCEPTION 'disposal: only % shipped classes are required as State archives; 148 carry an Archived trigger and three more are Retain Style 1 with no trigger at all', n_arch;
  END IF;
END
$verify$;
