-- =============================================================================
-- 0168_pool_fire_register_class.sql — the records classification placeholders
-- for a pool's own file and for a building's fire safety file.
--
-- Two rows, on the terms migration 0214 and seed 0135 set: every records
-- register gets a row so a council can SEE that the register exists and is
-- unmapped, rather than discovering it when a document comes out of the EDRMS
-- export with no sentence on it. NO DISPOSAL CLASS IS SEEDED, which is the rule
-- for every register in this product: a sentence that arrives in a seed is a
-- sentence nobody made.
--
-- WHAT IS DIFFERENT ABOUT THESE TWO
-- -----------------------------------------------------------------------------
-- Both fall to FA450-17.02 on the authority's own words, and 17.02's record list
-- names them almost exactly: "notifications of inspections and certifications
-- submitted by owners or business or service operators as evidence of compliance
-- with standards and regulations" IS an annual fire safety statement, and
-- "certifications and notifications as to whether land is subject to outstanding
-- notices or orders" is what a pool certificate becomes the moment a property is
-- sold.
--
-- The hard part in each case is the SAME hard part as the food register's and it
-- has a DIFFERENT answer in each, which is why these are two notes and not one.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('pool', NULL, 'Swimming pool', NULL, 'council', 'Pool {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THE CLASS IS FA450-17.02 "Inspections and investigations". The authority''s own scope line covers '
   || '"inspections and investigations of businesses, facilities, buildings, water cooling systems, food premises '
   || 'etc.", and its record list names "notices to entry, to comply, rectify or remediate", "reports", "inspection '
   || 'and investigation records and supporting documentation" and "infringements and penalty notices". '
   || 'RETAIN MINIMUM OF 7 YEARS AFTER ACTION COMPLETED, then destroy, on a user-defined Completed Date. '
   || 'AND THE COMPLETED DATE IS THE DAY THE POOL STOPS BEING A POOL, not the day a certificate expired and not the '
   || 'day of the last inspection. This is the same question the food register has and it has a cleaner answer here, '
   || 'because a pool genuinely ends: it is filled in, it is removed, or the council finds it was never a pool within '
   || 'the meaning of the Act. The register keeps `ceased_on` for exactly this, and seven years run from then across '
   || 'the whole file. A council that instead ran seven years from each certificate would be destroying the '
   || 'inspection history of a pool that is still in the ground, which is the history the register exists to hold: '
   || '"has anybody ever found a problem with this barrier" is the question asked after a drowning, and the answer '
   || 'may be twelve years old. '
   || 'THE CERTIFICATE IS THE DOCUMENT THAT OUTLIVES THE FILE''S OBVIOUS USEFULNESS. A certificate of compliance, or '
   || 'the notice of non-compliance that stood in its place, is what a purchaser relied on and what a council '
   || 'certified. It is on this file and it is disposed of with it, not three years after it expired. '
   || 'TWO CLASSES COME BEFORE 17.02 FOR PARTICULAR DOCUMENTS. '
   || '(1) FA450-17.01 "Key records" is REQUIRED AS STATE ARCHIVES and takes the council''s final report where an '
   || 'enforcement or inspection programme has "widespread public health and safety or compliance issues that impact '
   || 'the local government area". A council''s own review of its pool inspection programme after a drowning in the '
   || 'area is in there, not in 17.02. '
   || '(2) THE DIRECTION UNDER s 23 IS NOT FILED HERE AT ALL. It is a regulatory order, given through the orders '
   || 'module, and it is classified on the "order" register with its own note and its own clock, which runs from when '
   || 'that matter finished rather than from when the pool was filled in. The inspection keeps the LINK; the order '
   || 'keeps the document. '
   || 'SECURITY MARKING IS COUNCIL and that is a decision rather than a default. Whether a pool at a given address '
   || 'has a current certificate of compliance is information a purchaser is entitled to and a council certifies on '
   || 'request. What is NOT ordinary is the PHOTOGRAPH an officer brings back, which is a picture over somebody''s '
   || 'back fence and very often has a child in it, and a council that files those here should give them a document '
   || 'type with its own marking. '
   || 'AND THE EXEMPTION IS THE DOCUMENT TO FIND FAST. An exemption granted under s 22 says a pool may lawfully stay '
   || 'as it is, with its grounds. It is the first document anybody asks for after an incident, and it is on this '
   || 'file rather than in a policy folder.'),
  ('fire_safety_building', NULL, 'Building fire safety', NULL, 'council', 'Fire safety {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THE CLASS IS FA450-17.02 "Inspections and investigations", and the authority names this work in terms: its '
   || 'record list includes "notifications of inspections and certifications submitted by owners or business or '
   || 'service operators as evidence of compliance with standards and regulations", which is an annual fire safety '
   || 'statement described exactly. RETAIN MINIMUM OF 7 YEARS AFTER ACTION COMPLETED, then destroy, on a '
   || 'user-defined Completed Date. '
   || 'THE COMPLETED DATE HERE IS THE HARDEST IN THE PRODUCT, and the honest answer is the one this register '
   || 'supports: the action is completed WHEN THE BUILDING CEASES TO HAVE A FIRE SAFETY SCHEDULE, which in practice '
   || 'means when it is demolished or when a later consent replaces the schedule entirely. It is NOT the date of each '
   || 'statement. A statement certifies that measures installed under a consent still perform to the standard that '
   || 'consent required, so the chain of statements is the evidence that a building has been maintained continuously '
   || 'since it was built, and a council that destroyed each statement seven years after it was lodged would be '
   || 'destroying the middle of that chain while the building still stands. The question asked after a fire is "when '
   || 'was this system last certified, and by whom, and what did the schedule require of it then", and a '
   || 'twelve-year-old statement is a perfectly ordinary answer. '
   || 'THE SCHEDULE ITSELF MAY BELONG TO THE APPLICATION. FA450-09.02 "Applications - Significant" is REQUIRED AS '
   || 'STATE ARCHIVES and FA450-09.03 "Applications - other" keeps a major development''s file for 20 years after '
   || 'action completed; both list "decisions, notices and orders (including appeal processes)" and "associated '
   || 'certificates" among an application''s own records. A fire safety schedule attached to a development consent is '
   || 'one of those, so where the building keeps a `da_id` the SCHEDULE follows the application''s sentence and the '
   || 'STATEMENTS follow this one. That split is deliberate and a council should decide it rather than inherit it. '
   || 'THE FIRE SAFETY ORDER IS NOT FILED HERE. It is a regulatory order, given in Orders & Notices under the '
   || 'Environmental Planning and Assessment Act, and classified on the "order" register with its own clock. A '
   || 'building whose schedule was created BY such an order keeps the reference; the order keeps the document. '
   || 'SECURITY MARKING IS COUNCIL. A current fire safety statement is a document the owner must display prominently '
   || 'in the building, so it is about as public as a council record gets, and the schedule is what a purchaser, a '
   || 'strata manager and a practitioner all ring up asking for. The one thing on this file that is NOT ordinary is '
   || 'an assessment that identifies a defect in a fire system in an occupied residential building, which is a map '
   || 'of how to get into a building and where it will not alarm, and a council that files those here should give '
   || 'them a document type with its own marking.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
