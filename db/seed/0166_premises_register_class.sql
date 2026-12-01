-- =============================================================================
-- 0166_premises_register_class.sql — the records classification placeholder for
-- a premises' own file.
--
-- One row, on the terms migration 0214 and seed 0135 set: every records register
-- gets a row so a council can SEE that the register exists and is unmapped,
-- rather than discovering it when a document comes out of the EDRMS export with
-- no sentence on it. NO DISPOSAL CLASS IS SEEDED, which is the rule for every
-- register in this product: a sentence that arrives in a seed is a sentence
-- nobody made.
--
-- WHY THIS REGISTER'S NOTE IS ABOUT A CLOCK AND NOT A CLASS
-- -----------------------------------------------------------------------------
-- The class itself is not the hard part here. FA450-17.02 names this work in
-- terms. What is hard is that an inspection program is a CYCLE rather than a
-- matter, so the "action completed" date that the authority disposes on is not
-- obvious, and a council that computes it from the wrong event either destroys
-- its inspection history while the business is still trading or keeps it for
-- ever.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('premises', NULL, 'Regulated premises', NULL, 'council', 'Premises {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THE CLASS IS FA450-17.02 "Inspections and investigations", and the authority names this work more directly '
   || 'than it names anything else in this product: its own scope line is "inspections and investigations of '
   || 'businesses, facilities, buildings, water cooling systems, food premises etc." and its record list includes '
   || '"reports", "food sampling and analysis", "inspection and investigation records and supporting documentation", '
   || '"notifications of inspections and certifications submitted by owners or business or service operators as '
   || 'evidence of compliance with standards and regulations" and "inspection reports and certificates, e.g. '
   || 'quarterly water cooling tower reports". RETAIN MINIMUM OF 7 YEARS AFTER ACTION COMPLETED, then destroy, on a '
   || 'user-defined Completed Date. '
   || 'AND THE COMPLETED DATE IS THE PROBLEM WORTH NAMING, because an inspection program is a cycle and not a '
   || 'matter. The action is NOT completed when an inspection ends: the next one is already scheduled, the premises '
   || 'is still trading, and the previous inspection is what the officer reads before walking in. Nor is it '
   || 'completed when a rating is superseded. The sensible reading, and the one this product supports by keeping '
   || '`closed_on` on the premises, is that the action is completed when THE PREMISES CLOSES: at that point there '
   || 'is no cycle, no business and no next inspection, and the seven years run from then across the whole file. A '
   || 'council that instead ran seven years from each inspection would be destroying the history of a cafe that has '
   || 'traded for twenty years while it is still open, which is exactly the history the register exists to hold. '
   || 'TWO CLASSES COME BEFORE 17.02 FOR PARTICULAR DOCUMENTS. '
   || '(1) FA450-17.01 "Key records" is REQUIRED AS STATE ARCHIVES and takes "final reports of the monitoring and '
   || 'inspections of businesses, facilities, buildings, water cooling systems, food premises etc. where there are '
   || 'widespread public health and safety or compliance issues that impact the local government area, or where the '
   || 'organisation is the lead agency". An outbreak investigation across a dozen premises is in there, not in '
   || '17.02, and so is a council''s own report on one. It also takes legacy "registers of licensed premises such as '
   || 'boarding houses, caravan parks, parking stations, skin penetration premises, theatres, public halls, noxious '
   || 'trades, common lodging houses", which is most of the non-food half of this register. '
   || '(2) THE IMPROVEMENT NOTICE AND THE PROHIBITION ORDER ARE NOT FILED HERE AT ALL. They are regulatory orders, '
   || 'given through the orders module, and they are classified on the "order" register with their own note and '
   || 'their own clock, which runs from when that matter finished rather than from when the premises closed. The '
   || 'inspection keeps the LINK to the order; the order keeps the document. '
   || 'SECURITY MARKING IS COUNCIL and not confidential, and this one is a deliberate decision rather than a '
   || 'default. A rating is published by the council on its own website with the proprietor''s agreement, and '
   || 'whether a food premises is clean is information the public is entitled to. The documents on the file that '
   || 'are NOT ordinary are the photographs an officer brings back from inside a kitchen and anything a proprietor '
   || 'said about their own circumstances in asking for a review, and a council that files those here should give '
   || 'them a document type with its own marking. '
   || 'THE SAMPLE RESULT IS A THIRD PARTY''S DOCUMENT. A food sample sent to a laboratory comes back with a report '
   || 'that names the laboratory and its accreditation as well as the premises, and it is evidence in a prosecution. '
   || 'It is named in 17.02''s own list and belongs on this file, kept with it.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
