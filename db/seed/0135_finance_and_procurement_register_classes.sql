-- =============================================================================
-- 0135_finance_and_procurement_register_classes.sql
--
-- SEVEN NEW REGISTERS GET A DEFAULT CLASSIFICATION ROW. WHAT THEY ARE FILED AS
-- IS STILL THE COUNCIL'S DECISION.
--
-- ========================= WHY THIS FILE EXISTS ==============================
--
-- Until this delivery a council could attach a document to a property, a rate
-- assessment, a hardship application, a customer, a permit, a development
-- application, an asset, a service request, a booking, a knowledge-base article,
-- a position, an employee, a WHS incident, a timesheet and a report to Council,
-- and to nothing at all in finance or procurement. The supplier's own invoice —
-- the most-filed document in a council's finance team — had nowhere to go.
--
-- The seven registers are registered in code
-- (apps/api/src/records/record-registers.ts) and the two sub-objects that are
-- PARTS of them, a goods receipt and a tender response, are in
-- records/file-parts.ts. Classification is DERIVED from the register and the
-- document type and is never typed (0214_record_metadata.sql), so a lookup has to
-- find SOMETHING for every register: without a `document_type IS NULL` fallback
-- row, /api/records/position reports the register under `missingFallback` and its
-- documents land unclassified and silently. That is the failure 0095 was written
-- to prevent, and this file is the seven rows that prevent it.
--
-- A NEW FILE rather than an edit to 0095, 0124, 0125 or 0127, because a seed
-- already recorded as applied is never read again (see "SEED PROFILES" in
-- db/run.js): editing an applied seed fixes a fresh install and leaves every
-- existing one exactly as wrong as it was. This is reference data a council owns
-- and edits, so it is NOT demo-fenced, and each insert is ON CONFLICT DO NOTHING
-- against the partial index from 0214, so an install that already has a row of
-- its own keeps it untouched.
--
-- ==================== WHAT THESE ROWS DO NOT DO ==============================
--
-- `disposal_class` IS NULL on all seven, exactly as on every other row of 0095,
-- 0124, 0125 and 0127. A retention decision that arrives in a seed is a decision
-- nobody made, it looks authoritative, it gets copied into an EDRMS, and a
-- council ends up destroying records on a schedule a software vendor invented.
-- These are the registers where that would do the most damage: a financial
-- transaction has a seven-year statutory minimum and a contract can run to
-- twelve years past expiry, so being wrong here is not an inconvenience.
--
-- What CAN be shipped honestly is the authority's own words. Every class number
-- and every disposition quoted below was read off db/authorities/GA_28_*.txt —
-- the published export this product already ships and seeds from — and not
-- remembered. Each is given with its classification number so it can be typed
-- straight into the picker.
--
-- ---- THE ONES THAT ARE STRAIGHTFORWARD -------------------------------------
--
--   GA28-07.01.01 "Financial transactions", scope "Records documenting the
--   organisation's financial transactions. Includes revenue, expenditure, debt
--   recovery and deposits." Disposition, verbatim: "Retain minimum of 7 years
--   after end of financial year in which transaction was completed, then destroy.
--   User Defined: End of Financial Year."
--
-- That is the sundry invoice, the supplier bill and the journal. All three are
-- the PRIMARY record of a transaction, which is the distinction GA28 draws
-- against its own neighbour:
--
--   GA28-07.01.06 "Not primary financial records", "Records relating to handling
--   money and managing the organisation's finances which are not the primary
--   record of the organisation's financial transactions." Disposition: "Retain
--   minimum of 2 years after end of financial year in which record was created,
--   then destroy."
--
-- A council that files working papers and reconciliation notes against a journal
-- will want BOTH, and the mechanism for that is the document type: the register
-- fallback carries the 7-year class and a typed row carries the 2-year one. The
-- note on each row says so, because the alternative is a records officer mapping
-- the register once and sentencing the working papers as if they were the ledger.
--
--   GA28-05.01.01 "Acquisitions (no tendering or contracting-out process)", whose
--   own list of included records is "formal requests for quotes and quotes
--   received / business cases and/or approvals / ORDERS / handover reports and
--   goods inwards books / correspondence and negotiations". Disposition: "Retain
--   minimum of 7 years after end of financial year in which transaction was
--   completed, then destroy."
--
-- That is the requisition and the purchase order, including the delivery docket
-- raised on the order ("goods inwards books" is the paper version of it). It is
-- the class for a purchase BELOW the tendering threshold, which is nearly all of
-- them; above the threshold the purchase is the tail of a tender and is sentenced
-- with it, which the note says.
--
-- ---- AND THE TWO THAT ARE NOT ----------------------------------------------
--
-- THE TENDER REGISTER HOLDS TWO CLASSES WITH DIFFERENT MINIMUMS, and one
-- register-level mapping cannot say both:
--
--   GA28-21.00.01 "Development, issue, evaluation and review" — the tender
--   itself, including "Requests for Tender (RFT) / records of arrangements for
--   carrying out the evaluation process / evaluation reports / recommendations".
--   "Retain minimum of 7 years after tender process completed, then destroy.
--   User Defined: Completed Date."
--
--   GA28-21.00.02 "Unsuccessful tenders" — "submissions / notifications of
--   outcome / reports on debriefing sessions", where the bid did not win or the
--   process was discontinued. "Retain minimum of 2 years after action completed,
--   then destroy."
--
-- An unsuccessful tenderer's submission is a PART of the tender's file in this
-- product (records/file-parts.ts), so a council that maps the register to
-- 21.00.01 and stops will hold losing bids for seven years rather than two. That
-- is lawful and it is not what the authority asks for, and a tender submission is
-- a company's pricing. The row says it in the words a records officer will read.
--
-- THE CONTRACT REGISTER DEPENDS ON WHETHER THE CONTRACT CAME FROM A TENDER, and
-- both answers are 12-or-7 years rather than one number:
--
--   GA28-21.00.03 "Contracts resulting from tenders" — including "final, approved
--   and signed versions of contracts or agreements / records of variation or
--   review". Two dispositions, both triggered on Expiry Date: 12 years and 7
--   years. GA28's own note: "In some cases the agreement may specify retention
--   periods for records relating to the agreement or the fulfilment of conditions
--   of the agreement."
--
--   GA28-04.00.01 "Hiring and use of consultants, contractors, vendors,
--   suppliers" — the same shape, 12 years and 7 years on Expiry Date, for an
--   engagement that did not come through a tender.
--
-- `property.procurement_contract.tender_id` records which it was, so this is a
-- register that WANTS to be typed — the same shape migration 0277 built for a
-- report to Council, where the class follows the body it was tabled at. It is not
-- typed here because the choice between the two classes is the council's and
-- shipping the typing would ship the decision with it. The note names the column.
--
-- ---- SECURITY MARKING -----------------------------------------------------
--
-- Descriptive metadata carried into the EDRMS export and the disposal run
-- listing. It is NOT an access control anywhere in this product; the module
-- permission is (see ENTITY_ACCESS in attachments/attachments.controller.ts).
--
-- `council` on six of the seven: a council's financial records are ordinary
-- council business, and most of what is in them is already in the annual
-- financial statements or on the GIPA contracts register.
--
-- `confidential` on the tender register alone, and that is the conservative
-- reading 0095 states for itself: before an award a tender file is other
-- companies' pricing, and being wrong in that direction costs somebody an access
-- request while being wrong in the other direction hands a competitor a bid.
-- =============================================================================

INSERT INTO platform.record_class_map
  (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES
  ('ar_invoice', NULL, 'Sundry invoice', NULL, 'council', 'Invoice {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is the DOCUMENTS FILED AGAINST A SUNDRY INVOICE: the signed order or request the charge was '
   || 'raised on, a purchase order quoted by the debtor, correspondence about a disputed amount, and the evidence '
   || 'behind a credit note. '
   || 'THE STARTING POINT IS GA28-07.01.01 "Financial transactions" (classification 028.07.01.01), scope "Records '
   || 'documenting the organisation''s financial transactions. Includes revenue, expenditure, debt recovery and '
   || 'deposits": retain minimum of 7 years after end of the financial year in which the transaction was completed, '
   || 'then destroy (user defined: End of Financial Year). An invoice is a primary financial record, so it is this '
   || 'class and not its 2-year neighbour. '
   || 'IF YOU FILE WORKING PAPERS HERE, give them their own document type and map that to GA28-07.01.06 "Not primary '
   || 'financial records" (028.07.01.06), 2 years after end of financial year. One register mapping covers every '
   || 'document type that has no mapping of its own, so without that the reconciliation note is sentenced as if it '
   || 'were the ledger.'),

  ('ap_invoice', NULL, 'Supplier bill', NULL, 'council', 'Bill {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is THE SUPPLIER''S OWN INVOICE and what came with it: the tax invoice as rendered, the delivery '
   || 'docket, the approval email, the statement a payment was matched against. Before this delivery this product '
   || 'held the council''s own numbers for a bill and no copy of the bill, so approving a payment meant trusting a '
   || 'keyed figure against a piece of paper in somebody else''s drawer. '
   || 'THE STARTING POINT IS GA28-07.01.01 "Financial transactions" (classification 028.07.01.01): retain minimum of '
   || '7 years after end of the financial year in which the transaction was completed, then destroy (user defined: '
   || 'End of Financial Year). '
   || 'CHECK THE TAX RULE SEPARATELY. Seven years is the authority''s minimum for the record; a council''s own '
   || 'obligation to keep a tax invoice for GST purposes runs from its own trigger and is not what this row decides. '
   || 'IF YOU FILE WORKING PAPERS HERE, give them a document type of their own and map it to GA28-07.01.06 "Not '
   || 'primary financial records" (028.07.01.06), 2 years after end of financial year.'),

  ('gl_journal', NULL, 'Journal', NULL, 'council', 'Journal {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is THE WORKING BEHIND A JOURNAL: the accrual schedule, the depreciation calculation, the '
   || 'reconciliation, the email approving an adjustment. The journal itself is a row in this system and is covered '
   || 'by the system''s own records; what is filed here is the evidence that the entry was right. '
   || 'THE JOURNAL IS A PRIMARY FINANCIAL RECORD and belongs to GA28-07.01.01 "Financial transactions" '
   || '(classification 028.07.01.01): retain minimum of 7 years after end of the financial year in which the '
   || 'transaction was completed, then destroy (user defined: End of Financial Year). '
   || 'MOST OF WHAT IS FILED AGAINST A JOURNAL IS NOT, and this is the register where that matters most. GA28 draws '
   || 'the line itself: GA28-07.01.06 "Not primary financial records" (028.07.01.06) is "records relating to handling '
   || 'money and managing the organisation''s finances which are not the primary record of the organisation''s '
   || 'financial transactions", 2 years after end of financial year. A reconciliation working paper is that. Decide '
   || 'which of the two this register''s fallback should be, and give the other one a document type. '
   || 'NOT GA28-07.01.07 "Chart of accounts" (028.07.01.07, until reference use ceases) — that is the account '
   || 'structure, not the entries posted to it.'),

  ('purchase_requisition', NULL, 'Purchase requisition', NULL, 'council', 'Requisition {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is WHAT JUSTIFIED A PURCHASE: the quotes received, the business case, the specification, the '
   || 'approval. '
   || 'THE STARTING POINT IS GA28-05.01.01 "Acquisitions (no tendering or contracting-out process)" (classification '
   || '028.05.01.01), whose own list of included records begins "formal requests for quotes and quotes received / '
   || 'business cases and/or approvals / orders": retain minimum of 7 years after end of the financial year in which '
   || 'the transaction was completed, then destroy (user defined: End of Financial Year). GA28-18.01.01 is the same '
   || 'disposition for services rather than goods, triggered on the completed date instead. '
   || 'THAT CLASS IS FOR A PURCHASE BELOW THE TENDERING THRESHOLD, which is nearly all of them. A requisition that '
   || 'became a tender is the front of a tender file and is sentenced with it under GA28-21.00.01, 7 years after the '
   || 'tender process completed.'),

  ('purchase_order', NULL, 'Purchase order', NULL, 'council', 'Order {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is THE ORDER AND WHAT ANSWERED IT: the order as sent to the supplier, the supplier''s '
   || 'acknowledgement, and the delivery dockets, which are filed as parts of this file rather than as records of '
   || 'their own because nobody asks for a goods receipt without already holding the order. '
   || 'THE STARTING POINT IS GA28-05.01.01 "Acquisitions (no tendering or contracting-out process)" (classification '
   || '028.05.01.01), which names both halves of this file in its own scope: "orders" and "handover reports and '
   || 'goods inwards books". Retain minimum of 7 years after end of the financial year in which the transaction was '
   || 'completed, then destroy (user defined: End of Financial Year). '
   || 'ABOVE THE TENDERING THRESHOLD the order is the tail of a tender and is sentenced with the tender or the '
   || 'contract it came from, not here. The order''s own record says which tender it came from if any.'),

  ('procurement_tender', NULL, 'Tender', NULL, 'confidential', 'Tender {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is THE TENDER FILE: the request for tender, the addenda, the evaluation plan and scoring, the '
   || 'recommendation, the public notice, and every submission received, which are filed as parts of this file. '
   || 'READ THIS BEFORE MAPPING IT, because ONE MAPPING CANNOT SAY BOTH ANSWERS. GA28 splits a tender file in two. '
   || 'GA28-21.00.01 "Development, issue, evaluation and review" (classification 028.21.00.01) is the tender itself, '
   || 'including "Requests for Tender (RFT), records of arrangements for carrying out the evaluation process, '
   || 'evaluation reports, recommendations": retain minimum of 7 years after the tender process completed, then '
   || 'destroy (user defined: Completed Date). GA28-21.00.02 "Unsuccessful tenders" (028.21.00.02) is "submissions, '
   || 'notifications of outcome, reports on debriefing sessions" where the bid did not win or the process was '
   || 'discontinued: retain minimum of 2 years after action completed, then destroy. '
   || 'SO IF YOU MAP THIS REGISTER TO 21.00.01 AND STOP, the council holds losing bids for seven years instead of '
   || 'two. That is lawful and it is not what the authority asks for, and a losing bid is another company''s pricing. '
   || 'Give unsuccessful submissions a document type of their own and map it to 21.00.02. '
   || 'Security marking is the conservative reading and is descriptive only: before an award this file is other '
   || 'companies'' commercial information. A council whose tenders are all open and published can change it.'),

  ('procurement_contract', NULL, 'Contract', NULL, 'council', 'Contract {ref}',
   'Placeholder, and the disposal class is deliberately empty like every other register. '
   || 'This register is THE CONTRACT ITSELF and what moved it: the signed agreement, the variations, the insurance '
   || 'and licence certificates, the performance reports, the correspondence about a dispute. '
   || 'WHICH CLASS APPLIES DEPENDS ON WHETHER IT CAME FROM A TENDER, and this system records which. '
   || 'GA28-21.00.03 "Contracts resulting from tenders" (classification 028.21.00.03) covers "final, approved and '
   || 'signed versions of contracts or agreements" and "records of variation or review": two dispositions, 12 years '
   || 'and 7 years, both triggered on the agreement''s expiry. GA28-04.00.01 "Hiring and use of consultants, '
   || 'contractors, vendors, suppliers" (028.04.00.01) is the same 12-and-7 shape for an engagement that did not go '
   || 'through a tender. GA28-04.00.02 (028.04.00.02) is the SUMMARY register of preferred suppliers, kept only until '
   || 'reference use ceases, and is not this. '
   || 'GA28''S OWN NOTE IS THE ONE TO READ: "In some cases the agreement may specify retention periods for records '
   || 'relating to the agreement or the fulfilment of conditions of the agreement." A contract can therefore set its '
   || 'own minimum above the authority''s, and the authority expects you to honour it. '
   || 'THIS REGISTER WANTS TO BE TYPED rather than mapped once: the contract record carries the tender it resulted '
   || 'from, so the two classes above can follow it the way a report to Council follows the body it was tabled at '
   || '(migration 0277). That typing is not shipped, because choosing between them is the council''s decision and '
   || 'shipping the typing would ship the decision with it.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;
