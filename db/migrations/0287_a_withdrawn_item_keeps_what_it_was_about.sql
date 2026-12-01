-- =============================================================================
-- 0287_a_withdrawn_item_keeps_what_it_was_about.sql
--
-- WITHDRAWING AN AGENDA ITEM DESTROYED ITS SUMMARY.
--
-- MeetingService.removeItem wrote the withdrawal REASON over the item's own
-- summary:
--
--     UPDATE property.agenda_item
--        SET status='withdrawn', summary = coalesce($2, summary)
--      WHERE id=$1
--
-- Those are two different facts. The summary is what the item was ABOUT, printed
-- on the agenda that went out to councillors and to the public; the reason is why
-- it came off. Writing one over the other loses the first permanently and leaves
-- the second sitting in a field every screen renders as a description — so the
-- published agenda's own history reads "Withdrawn at the General Manager's
-- request" where it used to say what the item was.
--
-- It matters most on exactly the item most likely to be withdrawn: a planning
-- matter pulled after the business paper went out, which somebody will ask about
-- months later.
--
-- Two columns, so the two facts can both be true, and a trigger-free backfill
-- that moves nothing: an item already withdrawn has lost its summary and this
-- cannot invent it back. What it can do is stop it happening again.
-- =============================================================================

ALTER TABLE property.agenda_item
  ADD COLUMN IF NOT EXISTS withdrawn_reason text,
  ADD COLUMN IF NOT EXISTS withdrawn_at     timestamptz;

COMMENT ON COLUMN property.agenda_item.withdrawn_reason IS
  'Why this item came off the agenda. Kept APART from `summary`, which is what '
  'the item was about: writing the reason over the summary (as removeItem did '
  'until 0287) loses the description printed on the published agenda.';

COMMENT ON COLUMN property.agenda_item.withdrawn_at IS
  'When the item was withdrawn. The audit log has it too; this is here so the '
  'agenda screens and the published history can show it without a join.';

-- Items already withdrawn get a timestamp so the column is not half-populated
-- for ever. Their summary is not recoverable and nothing here pretends it is.
UPDATE property.agenda_item
   SET withdrawn_at = COALESCE(withdrawn_at, updated_at)
 WHERE status = 'withdrawn' AND withdrawn_at IS NULL;
