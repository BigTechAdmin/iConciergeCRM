-- =============================================================================
-- 0206 — Two defects in the governance module that only showed up once the
--        finished screens were driven in a browser.
--
-- ---- 1. A PUBLISHED MINUTE COULD BE REWRITTEN, AND THE PUBLIC SAW IT --------
-- As shipped, property.v_public_minute_item read gov_minute_item.body LIVE. So
-- after minutes were published, an officer editing an item changed the document
-- on the council's website that instant, with no publication record for the
-- change and no second row anywhere saying what the wording used to be. Minutes
-- of a council meeting are a statutory record; a silent, unrecorded alteration
-- to a published resolution is exactly the state-of-council/audit risk §3.6,
-- §3.7 and §12 exist to remove, and it is the failure the REPORT side already
-- refuses (§6.3: an authorised report is locked, and a change needs a formal,
-- logged withdrawal and re-submission, "so there is never an untracked edit").
--
-- The report's answer — freeze it — is the wrong shape here, because minutes
-- have a lifecycle reports do not. §9 publishes them AS DRAFT and confirms them
-- at the NEXT meeting, and between those two points a council legitimately fixes
-- a misheard name or a typo. So the rule this migration puts in place is not
-- "frozen" and not "editable"; it is:
--
--     THE PUBLIC READS THE WORDING THAT WAS PUBLISHED, NEVER THE WORKING COPY.
--
-- gov_minute_item now carries TWO wordings. `body` is the working copy an
-- officer edits. `published_body` is what was last actually published, and it is
-- the only thing v_public_minute_item (rewritten at the bottom of this file)
-- will show. An edit to a published minute therefore cannot reach the public at
-- all until somebody publishes it again — at which point a gov_publication row
-- exists for that change, which is the property the module needed and did not
-- have. The two can never disagree, because the public record is not derived
-- from the working copy; it IS the published copy.
--
-- Around that, gov_minute_amendment records every post-publication edit: the
-- previous wording, the new wording, the officer, the timestamp and the REASON,
-- and the publication that eventually made it public. "What did this minute say
-- before somebody corrected it, who corrected it, why, and when did the public
-- see the correction" is one row.
--
-- AFTER CONFIRMATION, NOTHING. §9's confirmation at the next meeting is the
-- council adopting the record as true. From that moment the module refuses every
-- edit, and the answer to a genuine error found later is the one the Act and the
-- Model Code already give: the council corrects it BY RESOLUTION at a subsequent
-- meeting — a rescission or amendment motion, which is itself an agenda item, a
-- resolution and a minute of that later meeting. The confirmed minute is never
-- retyped; it is superseded on the record. The module cannot offer a quiet
-- "fix the old one" button without inviting precisely the thing it is here to
-- prevent.
--
-- ---- 2. THE RUNNING ORDER COULD NOT BE ARRANGED ----------------------------
-- §7 asks for "a configurable running order (e.g. mayoral minutes, notices of
-- motion, then reports in department order)", and §8 for a chair who can take an
-- item out of order. agenda_item.sort_order could only be set at insert and was
-- immediately overwritten by MeetingService.renumber(). `manual_order` is the
-- column that makes an officer's arrangement survive a renumber: renumber()
-- stays the single source of item NUMBERING, and reads this as the order to
-- number in. The three attribution columns beside it are §7's "each logged with
-- who added them and when", applied to the equivalent act of moving one.
--
-- Additive and idempotent throughout.
-- =============================================================================

-- ---- 1. The published wording, kept apart from the working copy -------------
ALTER TABLE property.gov_minute_item
  ADD COLUMN IF NOT EXISTS published_body       text,
  ADD COLUMN IF NOT EXISTS published_body_at    timestamptz,
  -- True between an amendment being made and that amendment being published.
  -- The governance screen shows it as "corrected, not yet public"; the publisher
  -- uses it to know there is something to publish.
  ADD COLUMN IF NOT EXISTS pending_amendment    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS amendment_count      int NOT NULL DEFAULT 0;

-- Minutes published before this migration existed have a published wording; it
-- is whatever `body` says, because until now the two were the same thing. Taking
-- the current text as the published text is the only honest backfill: it is what
-- the public has in fact been reading.
UPDATE property.gov_minute_item mi
   SET published_body    = mi.body,
       published_body_at = mn.published_at
  FROM property.gov_minutes mn
 WHERE mn.id = mi.minutes_id
   AND mn.published_at IS NOT NULL
   AND mi.published_body IS NULL;

-- ---- 2. The amendment record ------------------------------------------------
/**
 * One post-publication change to one minute item.
 *
 * `reason` is NOT NULL and the service will not take a blank one. A correction
 * to a statutory record with no stated reason is the thing an auditor cannot
 * distinguish from an alteration, and the whole point of this table is that the
 * distinction is on the record rather than in somebody's memory.
 *
 * `published_at` / `publication_id` are NULL until the amended minutes are
 * published again. While they are NULL the change exists, is attributed, and is
 * invisible to the public — which is the correct order of events.
 */
CREATE TABLE IF NOT EXISTS property.gov_minute_amendment (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  minutes_id     uuid NOT NULL REFERENCES property.gov_minutes(id) ON DELETE CASCADE,
  minute_item_id uuid NOT NULL REFERENCES property.gov_minute_item(id) ON DELETE CASCADE,
  amendment_no   int  NOT NULL,
  item_no        text,
  title          text,
  previous_body  text NOT NULL,
  new_body       text NOT NULL,
  reason         text NOT NULL,
  amended_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  amended_by     uuid,
  amended_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  publication_id uuid REFERENCES property.gov_publication(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gov_minute_amendment_uq     UNIQUE (minutes_id, amendment_no),
  CONSTRAINT gov_minute_amendment_reason_chk CHECK (btrim(reason) <> '')
);
CREATE INDEX IF NOT EXISTS idx_gov_minute_amendment_item
    ON property.gov_minute_amendment(minute_item_id, amended_at);
CREATE INDEX IF NOT EXISTS idx_gov_minute_amendment_unpublished
    ON property.gov_minute_amendment(minutes_id) WHERE published_at IS NULL;

-- A publication can now be an amended re-issue rather than the first issue, and
-- a reader of the publication history has to be able to tell which without
-- parsing the note.
ALTER TABLE property.gov_publication
  ADD COLUMN IF NOT EXISTS is_amendment boolean NOT NULL DEFAULT false;

-- ---- 3. The running order ---------------------------------------------------
ALTER TABLE property.agenda_item
  -- Set only by an explicit re-ordering. NULL means "wherever the configured
  -- running order puts it", which is the shipped behaviour and stays the default.
  ADD COLUMN IF NOT EXISTS manual_order int,
  ADD COLUMN IF NOT EXISTS order_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS order_changed_by_employee_id uuid REFERENCES property.employee(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS order_change_reason text;

COMMENT ON COLUMN property.agenda_item.manual_order IS
  'An officer''s explicit arrangement of this section. renumber() sorts by it when any item in the section has one, so a hand-arranged running order survives the next compile. See migration 0206.';

-- ---- 4. THE PUBLIC MINUTES VIEW, REWRITTEN ----------------------------------
-- Same three-way re-derivation of confidentiality as before (0205 part 2 — the
-- view re-checks the item, the report and the resolution rather than trusting a
-- flag), with ONE change: `body` is now the PUBLISHED wording, and an item with
-- no published wording is not in the view at all.
--
-- That single change is what makes an untracked public edit impossible. Not
-- "discouraged by a status check somewhere in a service" — impossible, because
-- the column the public reads is only ever written by the publisher.
DROP VIEW IF EXISTS property.v_public_minute_item;
CREATE VIEW property.v_public_minute_item AS
SELECT mi.id, mi.minutes_id, mi.agenda_item_id, mi.resolution_id, mi.item_no, mi.title,
       mi.sort_order,
       mi.published_body AS body,
       mi.published_body_at, mi.amendment_count,
       mn.meeting_id, mn.status AS minutes_status,
       mn.published_at, mn.confirmed_at
  FROM property.gov_minute_item mi
  JOIN property.gov_minutes mn      ON mn.id = mi.minutes_id
  LEFT JOIN property.agenda_item ai ON ai.id = mi.agenda_item_id
  LEFT JOIN property.gov_report r   ON r.id = ai.report_id
  LEFT JOIN property.gov_resolution res ON res.id = mi.resolution_id
 WHERE mn.published_at IS NOT NULL
   AND mi.published_body IS NOT NULL
   AND mi.is_confidential = false
   AND COALESCE(ai.is_confidential, false) = false
   AND COALESCE(r.is_confidential, false) = false
   AND COALESCE(res.is_confidential, false) = false;

COMMENT ON VIEW property.v_public_minute_item IS
  'THE public minutes. A confidential item never appears here, whichever of the four records carries the flag — and the wording shown is the one that was PUBLISHED, never the working copy, so an edit the public can see cannot exist without a publication record behind it. See migration 0206.';

-- ---- 5. Timestamps + audit on the new table ---------------------------------
DO $$ BEGIN
  DROP TRIGGER IF EXISTS trg_audit_gov_minute_amendment ON property.gov_minute_amendment;
  CREATE TRIGGER trg_audit_gov_minute_amendment
    AFTER INSERT OR UPDATE OR DELETE ON property.gov_minute_amendment
    FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', '');
END $$;
