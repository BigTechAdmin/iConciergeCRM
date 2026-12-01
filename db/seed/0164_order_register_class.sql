-- =============================================================================
-- 0164_order_register_class.sql — the records classification placeholder for a
-- regulatory order's own file.
--
-- One row, on the terms migration 0214 and seed 0135 set: every records
-- register gets a row so a council can SEE that the register exists and is
-- unmapped, rather than discovering it when a document comes out of the EDRMS
-- export with no sentence on it. NO DISPOSAL CLASS IS SEEDED, which is the rule
-- for every register in this product: a sentence that arrives in a seed is a
-- sentence nobody made.
--
-- WHY THIS REGISTER GETS THE LONGEST NOTE OF ANY OF THEM
-- -----------------------------------------------------------------------------
-- Because an order is classified by WHAT IT IS ABOUT and not by the fact that it
-- is an order, and this one register holds orders that fall across at least five
-- classes with five different sentences. Two of them are State archives. A
-- council that maps this register once, to the class it reads first, has made a
-- decision about its heritage records and its development consents without
-- noticing that it did.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('order', NULL, 'Regulatory order or notice', NULL, 'council', 'Order {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THE DEFAULT CLASS FOR THIS REGISTER IS FA450-17.02 "Inspections and investigations", and it fits better than '
   || 'any class in the authority fits any other register in this product, because the authority says so in terms. '
   || 'Its own list of records includes "notices to entry, to comply, rectify or remediate", "objections and '
   || 'submissions", "authorisations from other agencies to issue orders and notices" and "issue of notices for '
   || 'dumping of rubbish, notices to comply, health notices". That is this module: the notice of intention, the '
   || 'representations, the order and the inspection that followed it. RETAIN MINIMUM OF 7 YEARS AFTER ACTION '
   || 'COMPLETED, then destroy, on a user-defined Completed Date. '
   || 'AND "ACTION COMPLETED" IS NOT THE DAY THE ORDER WAS GIVEN, which is the trap worth naming because it is the '
   || 'one a council falls into. The action is not completed when the order is served, nor when its compliance date '
   || 'passes. It is completed when the matter is finished: the order complied with, or revoked, or set aside on '
   || 'appeal, or the council carried out the work itself and the cost it recovered has been paid. An order with an '
   || 'unpaid recovery against it is a live debt, and a council that computed seven years from the date of service '
   || 'would destroy the file while it was still suing on it. '
   || 'FOUR CLASSES COME BEFORE 17.02 FOR PARTICULAR ORDERS, and the first two are State archives. '
   || '(1) FA450-17.01 "Key records" is REQUIRED AS STATE ARCHIVES and covers the final reports of monitoring and '
   || 'inspections "where there are widespread public health and safety or compliance issues that impact the local '
   || 'government area, or where the organisation is the lead agency". A council''s enforcement campaign on a '
   || 'contaminated site or an outbreak is in there, not in 17.02. '
   || '(2) FA450-15.01 and FA450-15.02 take the heritage orders. The key heritage protection records in 15.01 are '
   || 'REQUIRED AS STATE ARCHIVES; interim conservation orders in 15.02 are kept 7 YEARS AFTER THE ORDER EXPIRES OR '
   || 'IS TERMINATED, which is a different clock from action completed. '
   || '(3) FA450-12.04 "Tree preservation notifications and orders" keeps a tree order for 7 YEARS AFTER THE TREE IS '
   || 'REMOVED or 7 years after the order is superseded, WHICHEVER IS LONGER. A tree that is still standing has no '
   || 'retention clock running at all, and filing tree orders under 17.02 gives a council permission to destroy them '
   || 'while the tree is alive. The catalogue ships the tree order as its own type for this reason and no other. '
   || '(4) FA450-12.05 covers notifications to destroy or eradicate pests, weeds or hazards: 7 years after action '
   || 'completed, which reads like 17.02 but is a different class and a different function. '
   || 'AN ORDER ABOUT A DEVELOPMENT MAY BELONG TO THE DEVELOPMENT, NOT TO THIS REGISTER. FA450-09.02 and 09.03 both '
   || 'list "decisions, notices and orders (including appeal processes)" among the records of an application, and '
   || '09.02 is REQUIRED AS STATE ARCHIVES for a significant development. So a development control order on a '
   || 'heritage-listed building is part of a State archive, and this product keeps the link to the application for '
   || 'exactly that reason: file the order on the application''s file and classify it with the application. '
   || 'SECURITY MARKING IS COUNCIL and not confidential, which is a decision rather than an oversight. Whether land '
   || 'is subject to an outstanding notice or order is information a council certifies to a purchaser, and the '
   || 'existence of an order is not a secret. The documents on the file that are NOT ordinary are the photographs an '
   || 'officer brings back from inside somebody''s premises and anything a person said in representations about their '
   || 'own circumstances, and a council that files those here should give them a document type with its own marking. '
   || 'THE COMPLAINANT IS NOT ON THIS FILE AND MUST NOT BE PUT ON IT. An order very often begins with a neighbour''s '
   || 'report, and the link to the service request is kept so an officer can get back to it. A copy of the complaint '
   || 'filed as a document against the order is a copy that goes out with the file, and in a neighbour dispute that '
   || 'is the fact that escalates it. Leave it on the service request, where it is already classified.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
