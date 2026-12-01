-- =============================================================================
-- 0108_sr_bees_on_council_land.sql
--   Bees on Council Land is something a resident reports, so a resident can
--   lodge it.
--
--   REPORTED. "there are bees on the land at 2 Worth Street, Chullora" came back
--   as **Overgrown Vegetation on Council Land**, confidently, and was lodged as
--   that. Two separate faults met in one sentence and the engine half of it is
--   fixed in sr-vocab.ts (the word "land" was making Overgrown eligible on its
--   own). This file is the catalogue half, and it is the more important one: the
--   resident's words were a plain, correct description of a request type this
--   council holds, staffs and works, and it was seeded is_public = false, so the
--   classifier could not have chosen it however well it read her sentence.
--
--   WHY IT IS THE ODD ONE OUT, which is the whole argument for changing it. The
--   service types still not lodgeable online after this are, every one of them,
--   a regulatory or investigative matter that a council opens with a statement
--   rather than a web form: asbestos, illegal building work, unlawful use of
--   premises, illegal tree removal, industrial air and noise pollution,
--   waterways pollution, a dog attack, noxious weeds, an overland-flow
--   assessment, and an additional bin, which carries a fee. Bees on Council Land
--   is none of those. It is a maintenance job on the council's own land, in the
--   same family as Dead Animal Removal, Vermin or Pest Complaint, Tree
--   Maintenance and Overgrown Vegetation on Council Land, and every one of those
--   is already public. Nothing about a swarm in a street tree needs a statement
--   taken over a counter, and the demonstration data has staff working these
--   requests already.
--
--   Same reasoning, and the same wording, as 0093 and 0094, which made ten and
--   then three more types lodgeable for exactly this reason: a council that
--   would rather take bees at the counter turns this one off in the catalogue
--   screen, and the app will then tell a resident so in a sentence instead of
--   filing their swarm as long grass.
--
--   Applied as a seed rather than a migration because it edits a SEEDED
--   reference row, which migrations run too early to see. Stated absolutely
--   rather than as an edit, so an install that has already been seeded is
--   corrected and a re-run is a no-op.
-- =============================================================================

UPDATE property.sr_request_type
   SET is_public = true
 WHERE code = 'BEES_COUNCIL'
   AND kind = 'service'
   AND is_public IS DISTINCT FROM true;
