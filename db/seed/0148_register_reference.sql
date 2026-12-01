-- =============================================================================
-- 0148_register_reference.sql
--
-- WHAT THE THREE REGISTERS SHIP WITH.
--
-- Almost nothing, and the one thing that does ship is a fallback row in the
-- records classification map, on exactly the terms migration 0214 and seed 0135
-- set: every records register must have a placeholder row so a council can SEE
-- that the register exists and is unmapped, rather than discovering it when a
-- document comes out of the export with no sentence on it.
--
-- NO CEMETERY, NO SECTION AND NO PLOT IS SEEDED. A cemetery is a real place
-- with real ground in it and a council's own numbering, and a demo cemetery in
-- a live register is a cemetery an officer has to delete before they can trust
-- the plot counts. The demo data is in 0149 and is fenced.
--
-- NO DISPOSAL CLASS IS SEEDED EITHER, which is the rule for every register in
-- this product: a sentence that arrives in a seed is a sentence nobody made.
-- What the note carries is the AUTHORITY AND THE READING, so a records manager
-- making the decision is making it with GA28 in front of them.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('cemetery_interment', NULL, 'Interment', NULL, 'confidential', 'Interment {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THIS IS THE ONE REGISTER IN THIS PRODUCT THAT IS NEVER DESTROYED, and the authority this install already '
   || 'carries says so in its own words. '
   || 'FA428-01.01 "Summary records or registers of: granting of interment rights, memorials erected in the cemetery, '
   || 'interments carried out, cremations carried out, disturbance/removal of remains, interments on private land, '
   || 'disposal of unclaimed ashes" is REQUIRED AS STATE ARCHIVES, with no retention period at all: the register is '
   || 'transferred rather than destroyed, ever. Its own note is the one to read, because it covers the case a council '
   || 'does not plan for: "if a cemetery operator ceases to direct the operations of a cemetery, the cemetery '
   || 'operator''s register must be sent to the Cemeteries Agency or disposed of as the Cemeteries Agency directs". '
   || 'SO THE DECISION HERE IS NOT HOW LONG TO KEEP IT. It is to map this register to FA428-01.01 and nothing else, so '
   || 'that nothing in this product ever offers to destroy it. '
   || 'THE SUPPORTING PAPER IS A DIFFERENT QUESTION and is why this register wants a document type or two. The '
   || 'application for interment and the interment right paperwork fall to FA428-01.09, 7 years after the date of last '
   || 'action; an exhumation or reburial to FA428-01.05, 7 years after the file is closed; a permit for a burial to '
   || 'FA428-01.06, 7 years after its expiry. Giving those a type of their own is what stops the whole file being kept '
   || 'as a State archive or, far worse, the register being destroyed with them. '
   || 'SECURITY MARKING IS CONFIDENTIAL and that is not conservatism: the file holds a death certificate and, where the '
   || 'council was given it, a cause of death. The register ENTRY is public in the sense that a council answers "where '
   || 'is my grandmother buried"; the FILE behind it is not.'),

  ('cemetery_right', NULL, 'Right of burial', NULL, 'council', 'Right of burial {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'A right of burial, which the Cemeteries and Crematoria Act 2013 calls an interment right, is a PROPRIETARY '
   || 'INTEREST IN LAND: it can be transferred, it can be inherited, and it is the authority on which the council '
   || 'permits the next interment in the plot. The document on this file is the deed or the receipt a family produces '
   || 'thirty years later to prove they hold it, which is the document a council is most often asked to find and least '
   || 'often can. '
   || 'THE REGISTER ITSELF IS FA428-01.01, the same entry as the interments and for the same reason: "granting of '
   || 'interment rights" is named in it and it is required as State archives. '
   || 'THE APPLICATION BEHIND EACH ONE IS FA428-01.09, "records relating to applications for interment, interment '
   || 'rights and memorials", 7 years after the date of last action, and FA428-01.07 covers the certificates and '
   || 'permits at 15 years after closure. '
   || 'THE TRAP WORTH NAMING: a perpetual right has no end date at all, so a retention triggered on expiry would never '
   || 'fire. FA428-01.09''s trigger is the date of LAST ACTION, which a transfer or an interment resets, and that is '
   || 'the behaviour a council actually wants here. Check the trigger on whatever class you choose against a right '
   || 'granted in 1974 that nobody has touched since.'),

  ('lease_agreement', NULL, 'Lease or licence', NULL, 'council', 'Lease {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is the AGREEMENT AND WHAT MOVED IT: the executed lease or licence, the plan of the premises, the '
   || 'certificates of currency, the rent review correspondence and the notices either side gave. '
   || 'THE STARTING POINT IS GA28-21.00.03 "Records relating to contracts resulting from tenders and supporting '
   || 'records" where the tenancy went to market, and GA28-04.00.01 "Records relating to the hiring and use of '
   || 'consultants, contractors, vendors, suppliers" otherwise. Both are a 12-and-7 shape triggered on the agreement''s '
   || 'expiry, and GA28''s own note allows the agreement to set a longer period than the authority does. '
   || 'BUT A LEASE OVER COMMUNITY LAND IS DIFFERENT and is the reason this note is long. Leasing or licensing community '
   || 'land under section 47 or 47A of the Local Government Act 1993 requires public notice and, over five years, the '
   || 'Minister''s consent. Those steps are the evidence that the council had the power to grant what it granted, and '
   || 'they outlast the tenancy: FA450-16.01 "Registers and summary records relating to land use and planning" is '
   || 'required as State archives. The register carries whether the land is community land, so a council that wants '
   || 'the two sentenced differently can give community land leases a document type of their own and map it there. '
   || 'An easement the council acquired is different again and belongs with the legal documents below: FA450-03.03.'),

  ('legal_document', NULL, 'Legal document', NULL, 'confidential', 'Legal document {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'THIS IS THE ONLY REGISTER IN THIS PRODUCT WHOSE WHOLE PURPOSE IS THE DOCUMENT. A deed, a land title dealing, a '
   || 'covenant, an easement, a court order: the instrument IS the record, and the register is an index to it. '
   || 'WHICH CLASS APPLIES DEPENDS ENTIRELY ON WHAT THE DOCUMENT IS, and the category on the record says which, which '
   || 'is why THIS REGISTER WANTS TO BE TYPED rather than mapped once. One sentence over the whole register would be '
   || 'wrong for most of it. '
   || 'GA28-13.01.01 covers legal advice that sets a precedent or concerns a significant matter and is REQUIRED AS '
   || 'STATE ARCHIVES; GA28-13.01.02 is ordinary advice at 15 years. GA28-13.02.01 covers the establishment, '
   || 'negotiation and maintenance of an agreement at 7 years after its expiry. GA28-13.04.01 covers a claim or case '
   || 'matter of significance and is required as State archives, which is where a court order about a council''s own '
   || 'land is likely to fall. FA450-03.03 covers the acquisition of an interest in land such as an easement, and '
   || 'FA450-16.01 covers the registers and summary records of land use. A contract is GA28-21. '
   || 'TWO THINGS TO READ BEFORE MAPPING. First, the record says whether the council holds the PAPER ORIGINAL and '
   || 'where it is, because a scanned deed under seal is not the instrument and a destruction decision made about the '
   || 'digital copy says nothing about the paper in the safe. Second, security marking is confidential by default: '
   || 'this register holds material that is privileged, under negotiation, or a court order about a named person.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
