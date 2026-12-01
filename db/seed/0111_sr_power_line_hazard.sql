-- =============================================================================
-- 0111_sr_power_line_hazard.sql
--   A fallen or sparking power line is a thing a resident reports, and this
--   catalogue had no word for it.
--
--   REPORTED. "a power line has come down across the road and it is sparking"
--   came back as **Roads Maintenance-Pothole/Road surface repair**. Half of that
--   is an engine fault and is fixed in apps/api/src/portal/portal.service.ts: the
--   resident's word "road" was being expanded into "surface", which is a word of
--   the pothole type's own name, so a place word was laundered into a problem
--   word and a live electrical hazard was ranked as a road-surface defect.
--
--   This file is the other half, and it is the half that decides what the
--   resident is actually told. With the engine corrected the sentence reaches no
--   type at all, because there is nothing in the catalogue it could reach: the
--   nearest thing is Street Lighting Fault, which is about a light that is out.
--   So the app would have declined the sentence and asked her to choose a
--   category, for a live wire on the ground, which is the one sentence in this
--   whole catalogue where the answer has to arrive in the first screenful.
--
--   WHY IT IS NOT LODGEABLE ONLINE, which is the point of adding it. In NSW the
--   network is the electricity distributor's, not the council's: Ausgrid,
--   Endeavour Energy and Essential Energy each run a 24-hour emergency line, and
--   a downed conductor is a 000 matter before it is anybody's service request. A
--   web form that accepts one and gives it a five-day service standard would be
--   the most dangerous row in the catalogue. Seeded is_public = false, it instead
--   reaches the referral path the classifier already has (PortalService §2b): the
--   app NAMES the service and tells the resident to phone, and because the row is
--   flagged is_possible_hazard it gets the urgent wording, which says to call 000
--   first if anyone is in immediate danger. Staff can still raise one at the
--   counter, and it carries a one-day standard and a one-hour response so it sits
--   at the top of the queue when they do.
--
--   THE SYNONYMS ARE CHOSEN TO STAY OUT OF THEIR NEIGHBOURS' WAY. "Fallen" is a
--   word Tree Maintenance is recognised by ("Fallen branch", "Fallen tree"), so
--   it appears here only inside whole phrases that also require "power": a
--   synonym vouches for its words only when the resident wrote all of them, so
--   "fallen tree branch" cannot reach this type. Nothing here contains "street"
--   or "light", which belong to Street Lighting Fault, and nothing is a bare
--   adjective, which is the lesson of 0093.
--
--   Applied as a seed rather than a migration because it adds a SEEDED reference
--   row, which migrations run too early to see. Stated so that a re-run is a
--   no-op and an install that has already been seeded gains the row.
-- =============================================================================

INSERT INTO property.sr_request_type
  (code, category_id, name, public_description, synonyms, sla_minutes, response_minutes,
   action_group_id, org_unit_id, is_possible_hazard, is_possible_claim, sort_order)
SELECT v.code, c.id, v.name, v.descr, v.syn, v.days*24*60, v.resp*60, ag.id, ag.org_unit_id, v.hazard, v.claim, v.so
FROM (VALUES
  ('POWER_LINE',    'ROADS',     'Power Line or Electrical Hazard',
   'A fallen, damaged or sparking power line, or any other live electrical hazard in a public place. '
   || 'The electricity network is not council''s, so these are taken by phone and passed straight to the distributor.',
   'Power line, Powerline, Power cable, Power pole, Fallen power line, Power line down, Powerline down, '
   || 'Live wire, Wire down, Overhead wire, Electrical wire, Electricity wire, Sparking wire, Sparking, '
   || 'Arcing, Electrocution, Electric shock, Substation',
   1, 1, 'WORKS', true, false, 158)
) AS v(code, cat_code, name, descr, syn, days, resp, ag_code, hazard, claim, so)
JOIN property.sr_category c ON c.code = v.cat_code
JOIN property.sr_action_group ag ON ag.code = v.ag_code
ON CONFLICT (code) DO NOTHING;

-- Standard workflow + responsible email, exactly as 0029 and 0093 do for theirs.
UPDATE property.sr_request_type t
   SET workflow_id = (SELECT id FROM property.sr_workflow WHERE code='standard'),
       responsible_email = COALESCE(t.responsible_email, (SELECT email FROM property.sr_action_group ag WHERE ag.id = t.action_group_id))
 WHERE t.workflow_id IS NULL;

-- Stated absolutely rather than as an edit, so a council that has already been
-- seeded is corrected too, and a re-run changes nothing.
UPDATE property.sr_request_type
   SET is_public = false
 WHERE code = 'POWER_LINE'
   AND is_public IS DISTINCT FROM false;
