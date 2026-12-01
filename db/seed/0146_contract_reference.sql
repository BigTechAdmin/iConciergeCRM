-- =============================================================================
-- 0146_contract_reference.sql
--
-- THE CONTRACT TYPES AND THE COMPLIANCE LIST A COUNCIL CANNOT MANAGE A CONTRACT
-- WITHOUT.
--
-- Reference data rather than demonstration data, and the same argument 0144
-- makes about units: a contract cannot be classified until there is something to
-- classify it as, and until then the planning checklist the requirement asks the
-- product to "automatically present" has nothing in it to present.
--
-- ==================== WHY THE CHECKLISTS ARE SHIPPED AT ALL ==================
--
-- Everywhere else in this product a council's own procedure is left empty on
-- arrival, on the principle that a decision which arrives in a seed is a
-- decision nobody made. The planning checklists below are the exception, and the
-- reason is that each item is a STATUTORY OR INSURANCE PREREQUISITE rather than
-- a preference: a council cannot lawfully execute a construction contract
-- without confirming the contractor's workers compensation cover, and a council
-- that adopted an empty checklist would not learn that from the product.
--
-- They are all editable and all deletable, every one says WHY it is there, and
-- not one of them carries a date, a dollar figure or a retention percentage,
-- because those are the parts that really are a council's own.
--
-- ===================== WHAT IS DELIBERATELY NOT SHIPPED ======================
--
-- · NO RETENTION PERCENTAGE on any type. Five per cent is the usual figure in
--   NSW civil work and it is still a commercial term of a particular contract.
-- · NO DEFECTS LIABILITY PERIOD except on construction, where twelve months is
--   what AS 2124 and AS 4000 both use as their default and a council writing a
--   construction contract without one has made a mistake rather than a choice.
-- · NO TEMPLATE WORDING. A council's contract wording comes from its lawyers.
-- =============================================================================

-- --- 1. The contract types -------------------------------------------------
INSERT INTO property.contract_type (code, name, description, category, expects_tender, notice_days, defects_months, sort_order)
SELECT v.code, v.name, v.descr, v.cat, v.tender, v.notice, v.defects, v.ord
  FROM (VALUES
    ('CONST',  'Construction and civil works',
     'Road, bridge, drainage, building and other physical works delivered by a contractor.',
     'Construction', true, 90, 12, 10),
    ('PROF',   'Professional services',
     'Consultancy, design, engineering, planning, audit and legal services.',
     'Professional services', false, 60, NULL, 20),
    ('SUPPLY', 'Supply of goods',
     'A standing arrangement to supply materials, parts or equipment.',
     'Supply', false, 60, NULL, 30),
    ('SERV',   'Supply of services',
     'Recurring services such as cleaning, waste collection, mowing or security.',
     'Services', true, 90, NULL, 40),
    ('MAINT',  'Maintenance, schedule of rates',
     'Works ordered against agreed unit rates rather than a lump sum, including road maintenance council performs for the state.',
     'Maintenance', true, 90, NULL, 50),
    ('HIRE',   'Plant and equipment hire',
     'Hire of plant with or without an operator, usually at an hourly or daily rate.',
     'Plant hire', false, 30, NULL, 60),
    ('ICT',    'Software, ICT and subscriptions',
     'Licences, hosted software, support agreements and telecommunications.',
     'ICT', false, 90, NULL, 70),
    ('GRANT',  'Grant-funded project',
     'Work the council delivers under a funding deed, where the funding body sets the reporting and the claim schedule.',
     'Grant funded', false, 60, NULL, 80),
    ('LEASE',  'Lease or licence of council land',
     'A tenant or licensee occupying council property. The occupation itself is managed in the Registers module; this is the agreement behind it.',
     'Property', false, 180, NULL, 90)
  ) AS v(code, name, descr, cat, tender, notice, defects, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.contract_type t WHERE lower(t.code) = lower(v.code));

-- --- 2. The planning checklists -------------------------------------------
/* Each row says what has to be true before the contract is executed, and the
 * `detail` says why, because a checklist item an officer cannot see the point of
 * is an item that gets ticked without being done. */
INSERT INTO property.contract_type_checklist (contract_type_id, phase, label, detail, is_required, sort_order)
SELECT t.id, 'planning', v.label, v.detail, v.req, v.ord
  FROM (VALUES
    -- Every kind of contract.
    ('ALL',    'Procurement method recorded and compliant',
     'Section 55 of the Local Government Act 1993 requires tendering at or above the prescribed amount. The method and the estimated value both have to be on the record before award, because afterwards the question cannot be answered.', true, 10),
    ('ALL',    'Contractor''s public liability insurance current',
     'The certificate of currency has to be held and in date, not promised. It is recorded against the contractor so it covers every contract they hold.', true, 20),
    ('ALL',    'Contractor''s workers compensation cover confirmed',
     'A council that engages an uninsured contractor can be left carrying a worker''s claim. Confirm the policy or, for a sole trader with no workers, hold their written declaration.', true, 30),
    ('ALL',    'Contract owner named',
     'One officer accountable for the contract. Without a name, every notification this module sends has nowhere to go.', true, 40),
    ('ALL',    'Delegation to enter the contract confirmed',
     'The person signing must hold the delegation for the contract''s value. Check it against the current instrument of delegation, not against custom.', true, 50),
    ('ALL',    'Records file created and the contract classified',
     'The contract file is a State record. Create it before execution so correspondence has somewhere to be filed from the first day.', true, 60),
    -- Construction.
    ('CONST',  'Works insurance (contract works) certificate held',
     'Separate from public liability: it covers the works themselves while they are being built, and the policy is usually specific to the project.', true, 70),
    ('CONST',  'SafeWork NSW licences held for the high risk work involved',
     'Scaffolding, rigging, asbestos removal, confined space and demolition each require a licence. Hold the licence numbers before anybody is on site.', true, 80),
    ('CONST',  'Work health and safety management plan received and reviewed',
     'Required for construction work over the threshold in the WHS Regulation, and the council is a person conducting a business or undertaking on its own site.', true, 90),
    ('CONST',  'Site inductions and traffic control plans arranged',
     'A traffic control plan on a public road has to be prepared by an accredited person and approved before work starts.', true, 100),
    ('CONST',  'Defects liability period and retention agreed in writing',
     'Both are commercial terms. The dates matter because the last retention cannot be released until the defects liability period has run.', true, 110),
    -- Professional services.
    ('PROF',   'Professional indemnity insurance current, with the sum insured recorded',
     'A design error is not covered by public liability. The sum insured should bear some relation to the value of what is being designed.', true, 70),
    ('PROF',   'Conflict of interest declaration received',
     'A consultant advising the council on a matter they have an interest in is the conflict most often found afterwards.', true, 80),
    ('PROF',   'Intellectual property and deliverable ownership stated',
     'A council that pays for a design and does not own it cannot use it again.', true, 90),
    -- Services.
    ('SERV',   'Service levels and how they will be measured agreed',
     'A services contract with no measurable standard cannot be enforced and cannot be scored.', true, 70),
    ('SERV',   'Police checks or Working With Children Checks obtained where the work requires them',
     'Required where contractors work unsupervised in child-related settings such as a library, a pool or a childcare centre.', false, 80),
    -- Maintenance / schedule of rates.
    ('MAINT',  'Schedule of rates attached and the rise and fall basis stated',
     'Rates quoted today are claimed against for a year or more, so how they move has to be agreed in advance.', true, 70),
    ('MAINT',  'Annual value estimated and the approval obtained for the estimate',
     'A schedule of rates contract has no lump sum, so the delegation is checked against the estimated annual spend.', true, 80),
    -- Plant hire.
    ('HIRE',   'Plant registration, insurance and operator tickets held',
     'Hired plant is the council''s risk while it is on the council''s site, and an unticketed operator is the council''s problem.', true, 70),
    ('HIRE',   'Rates, standing time and minimum hire period agreed',
     'Standing time is where a hire account goes wrong, and it is never in dispute until the invoice arrives.', true, 80),
    -- ICT.
    ('ICT',    'Data location, ownership and exit arrangements recorded',
     'Where the council''s data is held, who owns it, and how it is returned at the end. The last of the three is the one nobody asks until they need it.', true, 70),
    ('ICT',    'Privacy and security obligations stated',
     'A supplier holding residents'' personal information is handling it on the council''s behalf and the council remains answerable for it.', true, 80),
    -- Grant funded.
    ('GRANT',  'Funding deed obligations transcribed onto the contract record',
     'The funding body''s reporting dates, acknowledgement requirements and claim schedule are what the council is held to, and they are not the contractor''s dates.', true, 70),
    ('GRANT',  'Milestones aligned with the funding body''s claim points',
     'A milestone the council pays the contractor for but cannot yet claim from the funding body is the council carrying the cash.', true, 80),
    -- Lease or licence.
    ('LEASE',  'Public notice and any ministerial consent obtained',
     'Leasing community land requires public notice under the Local Government Act, and some terms require the Minister''s consent.', true, 70),
    ('LEASE',  'Insurance, permitted use and make-good obligations recorded',
     'Who insures what, what the premises may be used for, and the state it has to be left in.', true, 80)
  ) AS v(type_code, label, detail, req, ord)
  JOIN property.contract_type t
    ON (v.type_code = 'ALL' OR lower(t.code) = lower(v.type_code))
 WHERE NOT EXISTS (
         SELECT 1 FROM property.contract_type_checklist x
          WHERE x.contract_type_id = t.id AND x.phase = 'planning' AND x.label = v.label);

-- --- 3. The closure checklists --------------------------------------------
/* The requirement asks for a workflow that ensures outstanding defects,
 * financial obligations and compliance checks are resolved BEFORE closure. These
 * are the items the service refuses to close a contract without. */
INSERT INTO property.contract_type_checklist (contract_type_id, phase, label, detail, is_required, sort_order)
SELECT t.id, 'closure', v.label, v.detail, v.req, v.ord
  FROM (VALUES
    ('ALL', 'All invoices received and paid, or the final account agreed',
     'A contract closed with an invoice still to come leaves a commitment nobody is watching and a creditor who thinks the matter is open.', true, 10),
    ('ALL', 'All retentions, guarantees and deposits released or accounted for',
     'This is the obligation most often missed. A bank guarantee the council never returned ties up the contractor''s facility for years and is the council''s to give back.', true, 20),
    ('ALL', 'Outstanding defects rectified or recorded as accepted',
     'Either they were fixed or the council decided to accept them. Both are answers; silence is not.', true, 30),
    ('ALL', 'Contractor performance scored',
     'The score is what the next tender evaluation reads. Recorded at closure because by the next procurement nobody remembers.', true, 40),
    ('ALL', 'Lessons learned recorded',
     'One paragraph, written while it is fresh, read by whoever writes the next contract of this kind.', false, 50),
    ('ALL', 'Contract file complete and ready for archiving',
     'The records officer is told automatically when the contract closes, and the file has to be complete before they act on it.', true, 60),
    ('CONST', 'Defects liability period expired, or its expiry date recorded',
     'The final retention cannot be released before it runs, so a construction contract can be practically complete long before it can be closed.', true, 70),
    ('CONST', 'Work as executed drawings and asset data handed over',
     'Without them the council has a new asset it cannot maintain and cannot value.', true, 80),
    ('GRANT', 'Final acquittal lodged with the funding body',
     'The last claim and the final report. A grant unacquitted is money a council may have to give back.', true, 70),
    ('ICT',  'Data returned or destroyed, and access removed',
     'Confirm what happened to the council''s data and that the supplier''s access to council systems has been revoked.', true, 70)
  ) AS v(type_code, label, detail, req, ord)
  JOIN property.contract_type t
    ON (v.type_code = 'ALL' OR lower(t.code) = lower(v.type_code))
 WHERE NOT EXISTS (
         SELECT 1 FROM property.contract_type_checklist x
          WHERE x.contract_type_id = t.id AND x.phase = 'closure' AND x.label = v.label);

-- --- 4. What every contractor must hold -----------------------------------
/* The list that makes "missing" computable. Without it the product could only
 * report on documents that exist, and a contractor with no public liability
 * certificate at all would look compliant because nothing had expired. */
INSERT INTO property.compliance_requirement (code, name, description, applies_to_category, is_mandatory, notice_days, sort_order)
SELECT v.code, v.name, v.descr, v.cat, v.mand, v.notice, v.ord
  FROM (VALUES
    ('PLI',   'Public liability insurance',
     'Certificate of currency. A council normally requires $20 million for works on public land, and the required amount is a term of the contract rather than a product setting.',
     NULL, true, 30, 10),
    ('WC',    'Workers compensation',
     'A policy, or a written declaration from a sole trader with no workers. A council that engages an uninsured contractor can be left carrying the claim.',
     NULL, true, 30, 20),
    ('PI',    'Professional indemnity insurance',
     'For design, advice and certification. Public liability does not cover a design error.',
     'Professional services', true, 30, 30),
    ('WORKS', 'Contract works insurance',
     'Covers the works themselves while they are being built. Usually specific to one project, so it is held against the contract rather than the contractor.',
     'Construction', true, 30, 40),
    ('MV',    'Motor vehicle insurance',
     'Where the contractor brings vehicles or plant onto council sites.',
     NULL, false, 30, 50),
    ('WHS',   'Work health and safety management plan',
     'Required for construction work above the threshold in the WHS Regulation. Reviewed rather than merely collected.',
     'Construction', true, 90, 60),
    ('SWL',   'SafeWork NSW licence',
     'High risk work licences: scaffolding, rigging, dogging, asbestos removal, demolition. Record the licence class and number.',
     'Construction', false, 30, 70),
    ('WWCC',  'Working With Children Check',
     'For contractors working unsupervised in child-related settings such as a library, a pool or a childcare centre.',
     NULL, false, 60, 80),
    ('CONTR', 'Contractor WHS induction',
     'The council''s own site induction, which is what makes the council''s WHS duty to a visiting worker a documented one.',
     NULL, false, 60, 90)
  ) AS v(code, name, descr, cat, mand, notice, ord)
 WHERE NOT EXISTS (SELECT 1 FROM property.compliance_requirement r WHERE lower(r.code) = lower(v.code));
