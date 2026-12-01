-- =============================================================================
-- 0059_sr_special_event_bins.sql — a Service Request type wired to a fee STRUCTURE.
--
-- "Special Event Bins" (waste) is a request a resident/event organiser lodges to
-- hire event bins with one or more collections. Rather than a single flat fee, it
-- prices through the composable SPECIAL_EVENT_BINS fee structure (seed 0058): the
-- structure's drivers (number of bins, number of collections) are collected as
-- intake questions and the engine calculates the fee — bin hire + collections +
-- delivery + refundable bond — with no per-module fee code.
--
-- This demonstrates the end-to-end wiring the fees module is built for:
--   fee items (Fees module) → fee structure (Fees module) → consumer (this SR type).
-- Idempotent.
-- =============================================================================

-- The request type itself, in the Waste & Bins category, handled by Waste Services,
-- pointing at the fee structure.
INSERT INTO property.sr_request_type
  (code, category_id, name, public_description, synonyms, sla_minutes, response_minutes,
   action_group_id, org_unit_id, is_possible_hazard, is_possible_claim, is_public, location_mode,
   fee_structure_id, sort_order)
SELECT 'SEB_HIRE', c.id,
       'Special Event Bins',
       'Hire waste bins for a community event or festival, including one or more collections and a refundable bond.',
       'Event, Bins, Festival, Waste, Hire, Collection',
       5*24*60, 24*60,
       ag.id, ag.org_unit_id, false, false, true, 'optional',
       fs.id, 245
  FROM property.sr_category c
  JOIN property.sr_action_group ag ON ag.code = 'WASTE'
  JOIN property.fee_structure fs ON fs.code = 'SPECIAL_EVENT_BINS'
 WHERE c.code = 'WASTE'
   AND NOT EXISTS (SELECT 1 FROM property.sr_request_type t WHERE t.code = 'SEB_HIRE');

-- Ensure an existing SEB_HIRE row is (re)pointed at the structure (e.g. if the type
-- pre-dates the structure, or a prior run inserted it before 0058).
UPDATE property.sr_request_type t
   SET fee_structure_id = fs.id
  FROM property.fee_structure fs
 WHERE t.code = 'SEB_HIRE' AND fs.code = 'SPECIAL_EVENT_BINS'
   AND t.fee_structure_id IS DISTINCT FROM fs.id;

-- Give it the standard default workflow + a responsible email if it has none.
UPDATE property.sr_request_type t
   SET workflow_id = w.id
  FROM property.sr_workflow w
 WHERE t.code = 'SEB_HIRE' AND w.is_default AND t.workflow_id IS NULL;
UPDATE property.sr_request_type
   SET responsible_email = 'waste@council.example'
 WHERE code = 'SEB_HIRE' AND responsible_email IS NULL;

-- Intake questions = the structure's drivers, so lodging collects what the engine
-- needs to price. Keyed by the driver key (bins, collections) to match the app's
-- own auto-field logic; number fields, required. Idempotent per (type, field_key).
INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, is_required, help_text, show_public)
SELECT t.id, v.seq, v.field_key, v.label, 'number', true, v.help, true
  FROM property.sr_request_type t
  CROSS JOIN (VALUES
    (1, 'bins',        'Number of bins',        'How many event bins are required for the booking.'),
    (2, 'collections', 'Number of collections', 'How many times the bins need to be emptied during the event.')
  ) AS v(seq, field_key, label, help)
 WHERE t.code = 'SEB_HIRE'
   AND NOT EXISTS (
     SELECT 1 FROM property.sr_type_field f
      WHERE f.type_id = t.id AND f.field_key = v.field_key);
