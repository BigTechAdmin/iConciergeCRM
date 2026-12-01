-- =============================================================================
-- 0159_infringement_register_class.sql
--
-- WHAT THE PENALTY NOTICE REGISTER SHIPS WITH IN THE RECORDS MAP.
--
-- One placeholder row, on exactly the terms migration 0214 and seed 0135 set:
-- every records register must have a row so a council can SEE that the register
-- exists and is unmapped, rather than discovering it when a document comes out
-- of the EDRMS export with no sentence on it.
--
-- NO DISPOSAL CLASS IS SEEDED, which is the rule for every register in this
-- product: a sentence that arrives in a seed is a sentence nobody made. What the
-- note carries is the AUTHORITY AND THE READING, so a records manager making the
-- decision is making it with the authority in front of them.
--
-- WHY THIS REGISTER IS WORTH A NOTE OF ITS OWN
-- -----------------------------------------------------------------------------
-- Because the trap in it is not the retention period. It is that the file a
-- penalty notice carries holds THREE different records with three different
-- reasons to exist, and a single register mapping sentences all three the same:
--
--   • the officer's PHOTOGRAPHS, which are the evidence a court election is
--     answered with. A contested notice with no photograph is a notice the
--     council withdraws, so destroying these early does not save space, it
--     loses cases;
--   • the STATUTORY DECLARATION nominating a driver, which is the document the
--     council has to produce when the person says "I nominated and heard
--     nothing";
--   • the REVIEW SUBMISSION a person posted in, which is what the council's own
--     reasons were written against.
--
-- All three are part of the notice and none of them outlives it. The decision a
-- council actually has to make is whether its own retention runs from the date
-- the notice was issued or from the date the MATTER finished, and the authority
-- is unambiguous that it is the second: a notice referred for enforcement is not
-- finished when the council last touched it.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('infringement', NULL, 'Penalty notice', NULL, 'confidential', 'Penalty notice {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THE STARTING POINT IS FA450-17.02 "Inspections and investigations", under LAWS, ENFORCEMENT, LICENSING AND '
   || 'PERMITS, which names "infringements and penalty notices" in its own list of included records alongside the '
   || 'notices to comply and the inspection reports they come out of: RETAIN MINIMUM OF 7 YEARS AFTER ACTION '
   || 'COMPLETED, then destroy, on a user-defined Completed Date. '
   || 'THE NEIGHBOUR TO READ BEFORE MAPPING ANYTHING IS FA450-17.01 "Key records", which is REQUIRED AS STATE '
   || 'ARCHIVES with no retention period at all. It covers the key records of enforcement and licensing: the final '
   || 'reports where there are widespread public health and safety or compliance issues across the local government '
   || 'area, or where this council is the lead agency. An ordinary parking notice is not one of those and must not be '
   || 'mapped as though it were; an enforcement campaign that became a matter of public health is, and a council that '
   || 'maps everything here as 17.02 has quietly decided that none of its enforcement is ever significant. '
   || 'THE TRIGGER IS THE OTHER ONE TO GET RIGHT. "Action completed" is not the day the notice was issued and it is not the '
   || 'day the council last touched it: a notice referred for enforcement is being pursued by Revenue NSW, and a '
   || 'notice elected to a court is before a court, and in both cases the matter is live somewhere that is not this '
   || 'product. Counting seven years from issue would destroy the council''s evidence while the fine was still being '
   || 'enforced in its name. This product records the date each of those ends arrives (paid, withdrawn, cautioned) and '
   || 'the resident erasure plan uses the same seven years from the same date, so the two agree. '
   || 'WHAT IS ON THE FILE, AND WHY ONE MAPPING IS PROBABLY NOT ENOUGH. The officer''s PHOTOGRAPHS are the evidence a '
   || 'court election is answered with, and a contested notice with no photograph is one the council withdraws. The '
   || 'STATUTORY DECLARATION nominating a driver is what answers "I nominated in time and heard nothing". The REVIEW '
   || 'SUBMISSION is what the council''s reasons were written against. If a council wants any of them kept or '
   || 'destroyed on a different footing from the notice, give it a document type of its own and map that type: one '
   || 'register mapping covers every document type that has no mapping of its own. '
   || 'SECURITY MARKING IS CONFIDENTIAL and that is not conservatism. The file names a person, places them at a place '
   || 'at a time, and in a review it carries whatever they told the council about themselves to explain the offence — '
   || 'which is routinely a hospital trip, a bereavement or a family emergency. '
   || 'NOT THE SAME REGISTER AS A PARKING PERMIT, deliberately: most notices are written at the kerb, but a dumping '
   || 'notice, a food premises notice and an unregistered-dog notice are not permits and must not inherit a permit''s '
   || 'sentence.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
