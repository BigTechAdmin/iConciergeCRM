-- =============================================================================
-- 0161_animal_register_class.sql — the records classification placeholder for a
-- companion animal's own file.
--
-- One row, on the terms migration 0214 and seed 0135 set: every records register
-- gets a row so a council can SEE that the register exists and is unmapped,
-- rather than discovering it when a document comes out of the EDRMS export with
-- no sentence on it. NO DISPOSAL CLASS IS SEEDED, which is the rule for every
-- register in this product: a sentence that arrives in a seed is a sentence
-- nobody made.
--
-- WHY THIS REGISTER NEEDS A LONGER NOTE THAN MOST
-- -----------------------------------------------------------------------------
-- Because the authority splits companion animal records THREE ways and the
-- split matters in the direction that costs a council: two of the three can be
-- destroyed when their reference use ceases, and the third cannot be touched
-- for five years. A council that maps this register once, to the first class it
-- reads, has given itself permission to destroy its own impounding and
-- destruction records whenever it likes.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('animal', NULL, 'Companion animal', NULL, 'council', 'Animal {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THREE CLASSES REACH THIS ONE REGISTER AND THE DIFFERENCE BETWEEN THEM IS THE WHOLE OF THIS NOTE. '
   || 'FA450-02.03 "Companion animals" is the registration and identification file: permanent identification forms, '
   || 'registration forms, change of owner and change of details forms, microchip verifications and declarations of '
   || 'ownership. RETAIN UNTIL ADMINISTRATIVE OR REFERENCE USE CEASES, then destroy. That is a short sentence with a '
   || 'long tail: for a LIVE animal the reference use does not cease, because the registration is for the animal''s '
   || 'life and the council answers "is this dog registered" from it. '
   || 'FA450-02.02 "Management of programs" is the POUND, and it is the one that is not discretionary. Its scope names '
   || '"collection, impounding, destruction or sale of stray animals" and "records of searches for owners": RETAIN '
   || 'MINIMUM OF 5 YEARS AFTER ACTION COMPLETED, then destroy, on a user-defined Completed Date. An impounding that '
   || 'ended in an animal being destroyed is covered by this and not by 02.03, and a council that mapped the whole '
   || 'register to 02.03 would have given itself permission to destroy the record of a destruction as soon as it '
   || 'stopped looking at it. If this council files pound documents against the animal, give them a document type of '
   || 'their own and map that type to FA450-02.02. '
   || 'FA450-02.04 "Pounds and other animal welfare services" is the daily operational paper, work orders, schedules '
   || 'and microchipping services: until administrative or reference use ceases. '
   || 'AND THE DANGEROUS DOG ENCLOSURE IS SOMEWHERE ELSE AGAIN. FA450-17.02 "Inspections and investigations", the same '
   || 'class the penalty notice register starts from, names "certificates of compliance for dangerous/restricted dog '
   || 'enclosures" in its own list: 7 YEARS AFTER ACTION COMPLETED. So the photographs and the certificate an officer '
   || 'brings back from an enclosure inspection are a seven-year record, and they are the evidence a prosecution for '
   || 'breaching a control requirement rests on. '
   || 'SECURITY MARKING IS COUNCIL and not confidential, which is a decision rather than an oversight: who owns which '
   || 'dog at which address is information a council gives out when a dog has bitten somebody, and the file itself is '
   || 'a registration rather than anything sensitive. The one document on it that is NOT ordinary is a photograph taken '
   || 'inside somebody''s yard during an enclosure inspection, and a council that files those here should consider a '
   || 'document type with its own marking. '
   || 'THE REGISTER THE COUNCIL DOES NOT RUN: the authority''s own note on 02.03 says the Companion Animals Register '
   || '"is now managed by the NSW Government", and the class is kept so legacy copies can be disposed of. LGERP '
   || 'transmits nothing to it and records only that a named officer lodged something there.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
