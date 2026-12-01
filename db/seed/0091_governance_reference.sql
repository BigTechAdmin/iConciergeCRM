-- =============================================================================
-- 0091_governance_reference.sql — the reference data a REAL council needs to run
-- a meeting on day one. Deliberately NOT fenced: `seed --clean` keeps all of it.
--
-- What is here is the difference between a module that a council can use and a
-- module that presents them with eleven empty configuration screens:
--
--   * The NSW compliance ruleset, with the notice periods, quorum rule and
--     publication timeframes read from the Local Government Act 1993 and the
--     Model Code of Meeting Practice. Migration 0203 explains why these are DATA
--     — the same platform sold into Victoria gets a second row here, not a
--     rebuild.
--   * The nine grounds in s 10A(2) on which a meeting may be closed, each with
--     the wording the resolution to close has to use. A council that types that
--     wording from memory at 9pm gets it wrong eventually, and the Act cares.
--   * Three meeting types and the running order of business.
--   * A standard council report template with the eight sections §6.1 names, and
--     which of them are mandatory.
--   * A two-stage approval chain — manager review, then authorisation — whose
--     steps name a REQUIREMENT rather than a person, so it works on an empty
--     org chart and starts routing the moment a council loads theirs.
--   * The module's permissions, granted to the roles a council already has.
--
-- Idempotent: every insert is guarded on its natural key.
-- =============================================================================

-- ---- 1. The NSW ruleset -----------------------------------------------------
INSERT INTO property.governance_ruleset
  (jurisdiction, name, legislation,
   notice_days_ordinary, notice_days_extraordinary, notice_basis,
   business_paper_cutoff_days, agenda_publish_days_before, minutes_publish_days_after,
   quorum_basis, quorum_enforced,
   interest_declaration_required, pecuniary_interest_excludes, minutes_confirmation_required,
   extra)
SELECT 'NSW',
       'New South Wales — Local Government Act 1993',
       'Local Government Act 1993 (NSW); Local Government (General) Regulation 2021; OLG Model Code of Meeting Practice',
       -- s 9(1): notice of an ordinary meeting and of the business to be
       -- transacted, at least 3 days before. Counted in BUSINESS days here
       -- because the module counts every clock that way — see the note on
       -- property.add_business_days.
       3, 2, 'business',
       -- The council's own business-paper deadline, sitting inside the statutory
       -- one so that there is time to compile and publish. Five business days is
       -- the common NSW practice; it is a configuration, not a statute.
       5, 3, 10,
       -- s 368: a quorum is a majority of the councillors holding office.
       'majority', true,
       true, true, true,
       jsonb_build_object(
         'closureResolutionPreamble',
         'That the meeting be closed to the public in accordance with section 10A(2) of the Local Government Act 1993.',
         'modelCode', 'Model Code of Meeting Practice for Local Councils in NSW',
         'publicAddressAllowed', true)
WHERE NOT EXISTS (SELECT 1 FROM property.governance_ruleset WHERE jurisdiction = 'NSW');

-- ---- 2. Grounds for closing a meeting — s 10A(2)(a)–(i) ---------------------
-- The wording column is what the module prints into the closure resolution. Each
-- ends with the public-interest test the Act requires alongside the ground.
INSERT INTO property.governance_closure_ground
  (ruleset_id, code, short_name, description, resolution_wording, sort_order)
SELECT rs.id, v.code, v.short_name, v.description,
       'That the meeting be closed to the public in accordance with section 10A(2)(' || v.letter ||
       ') of the Local Government Act 1993 to consider {itemTitle}, on the grounds that the item concerns ' ||
       v.description || ', and that discussion of the matter in open meeting would be, on balance, contrary to the ' ||
       'public interest for the following reason: {reason}.',
       v.sort_order
FROM property.governance_ruleset rs
JOIN (VALUES
  ('a','10A(2)(a)','Personnel matters',
   'personnel matters concerning particular individuals (other than councillors)', 10),
  ('b','10A(2)(b)','Personal hardship',
   'the personal hardship of any resident or ratepayer', 20),
  ('c','10A(2)(c)','Commercial advantage',
   'information that would, if disclosed, confer a commercial advantage on a person with whom the council is conducting (or proposes to conduct) business', 30),
  ('d','10A(2)(d)','Commercial information',
   'commercial information of a confidential nature that would, if disclosed, prejudice the commercial position of the person who supplied it, confer a commercial advantage on a competitor of the council, or reveal a trade secret', 40),
  ('e','10A(2)(e)','Maintenance of law',
   'information that would, if disclosed, prejudice the maintenance of law', 50),
  ('f','10A(2)(f)','Security',
   'matters affecting the security of the council, councillors, council staff or council property', 60),
  ('g','10A(2)(g)','Legal advice',
   'advice concerning litigation, or advice that would otherwise be privileged from production in legal proceedings on the ground of legal professional privilege', 70),
  ('h','10A(2)(h)','Aboriginal significance',
   'information concerning the nature and location of a place or an item of Aboriginal significance on community land', 80),
  ('i','10A(2)(i)','Code of conduct',
   'alleged contraventions of the council''s code of conduct', 90)
) AS v(letter, code, short_name, description, sort_order) ON true
WHERE rs.jurisdiction = 'NSW'
  AND NOT EXISTS (SELECT 1 FROM property.governance_closure_ground g
                   WHERE g.ruleset_id = rs.id AND g.code = v.code);

-- ---- 3. Meeting types -------------------------------------------------------
INSERT INTO property.meeting_type (code, name, category, notice_rule, is_public, sort_order)
SELECT v.code, v.name, v.category, v.notice_rule, v.is_public, v.sort_order
FROM (VALUES
  ('ORD',   'Ordinary Council Meeting',       'ordinary',      'ordinary',      true,  10),
  ('EXT',   'Extraordinary Council Meeting',  'extraordinary', 'extraordinary', true,  20),
  ('CTTE',  'Committee Meeting',              'committee',     'ordinary',      true,  30),
  ('S355',  'Section 355 Committee',          'committee',     'ordinary',      true,  40),
  ('WKSP',  'Councillor Workshop',            'workshop',      'ordinary',      false, 50)
) AS v(code, name, category, notice_rule, is_public, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM property.meeting_type mt WHERE mt.code = v.code);

-- Minutes of a committee meeting are confirmed at the next meeting of the same
-- type; an ordinary meeting's at the next ordinary meeting.
UPDATE property.meeting_type mt SET minutes_confirmed_by_type_id = mt.id
 WHERE mt.minutes_confirmed_by_type_id IS NULL AND mt.category <> 'workshop';

-- ---- 4. The running order (§7) ---------------------------------------------
-- meeting_type_id NULL = "applies to every meeting type unless overridden".
-- 'department' means the items in that section are sequenced by the org unit's
-- own sort_order from the org chart (migration 0158) rather than by hand.
INSERT INTO property.agenda_section (meeting_type_id, code, label, sort_order, orders_by)
SELECT NULL, v.code, v.label, v.sort_order, v.orders_by
FROM (VALUES
  ('opening',          'Opening of Meeting and Acknowledgement of Country',  10, 'manual'),
  ('apologies',        'Apologies and Applications for Leave of Absence',    20, 'manual'),
  ('interests',        'Disclosures of Interest',                            30, 'manual'),
  ('confirmation',     'Confirmation of Minutes',                            40, 'manual'),
  ('mayoral_minute',   'Mayoral Minutes',                                    50, 'manual'),
  ('notice_of_motion', 'Notices of Motion',                                  60, 'manual'),
  ('question',         'Questions With Notice',                              70, 'manual'),
  ('report',           'Reports to Council',                                 80, 'department'),
  ('late_item',        'Late Items',                                         90, 'manual'),
  ('confidential',     'Confidential Session',                              100, 'manual'),
  ('closure',          'Closure',                                           110, 'manual')
) AS v(code, label, sort_order, orders_by)
WHERE NOT EXISTS (SELECT 1 FROM property.agenda_section s WHERE s.meeting_type_id IS NULL AND s.code = v.code);

-- ---- 5. The standard report template (§6.1) --------------------------------
INSERT INTO property.report_template (code, name, description, is_default)
SELECT 'STD', 'Standard Council Report',
       'The council''s standard report to an ordinary meeting. Sections marked mandatory must be completed before the report can be submitted for review.',
       true
WHERE NOT EXISTS (SELECT 1 FROM property.report_template WHERE code = 'STD');

INSERT INTO property.report_template_section
  (template_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation, is_confidential_only)
SELECT t.id, v.code, v.heading, v.guidance, v.sort_order, v.mandatory, v.recommendation, v.conf_only
FROM property.report_template t
JOIN (VALUES
  ('recommendation',  'Officer''s Recommendation',
   'The motion the council is asked to adopt. Write it so it can be moved word for word.', 10, true,  true,  false),
  ('purpose',         'Purpose',
   'One or two sentences: why is this report in front of the council?', 20, true,  false, false),
  ('background',      'Background',
   'What has happened so far, including any previous resolution of the council on this matter.', 30, true,  false, false),
  ('discussion',      'Discussion',
   'The substance: options considered, the officer''s assessment, and why the recommendation follows.', 40, true,  false, false),
  ('financial',       'Financial Implications',
   'Cost, budget line and whether funds are allocated. If there is no financial impact, say so — do not leave it blank.', 50, true, false, false),
  ('legal',           'Legal and Policy Implications',
   'The statutory framework, delegations relied on, and any policy the recommendation engages.', 60, true, false, false),
  ('risk',            'Risk Management',
   'The risks of adopting, and of not adopting, the recommendation.', 70, false, false, false),
  ('engagement',      'Community Engagement',
   'Who was consulted, how, and what they said.', 80, false, false, false),
  ('attachments',     'Attachments',
   'List each attachment in the order it is bookmarked in the business paper.', 90, false, false, false),
  ('confidential_annexure', 'Confidential Annexure',
   'Material that belongs only in the confidential version — commercial figures, personal details, legal advice. Never printed in the public business paper.',
   100, false, false, true)
) AS v(code, heading, guidance, sort_order, mandatory, recommendation, conf_only) ON true
WHERE t.code = 'STD'
  AND NOT EXISTS (SELECT 1 FROM property.report_template_section s WHERE s.template_id = t.id AND s.code = v.code);

-- A mayoral minute is a different document and needs its own shape.
INSERT INTO property.report_template (code, name, description, is_default)
SELECT 'MAYORAL', 'Mayoral Minute',
       'A minute of the Mayor, put to the meeting without going through the officer review chain.', false
WHERE NOT EXISTS (SELECT 1 FROM property.report_template WHERE code = 'MAYORAL');

INSERT INTO property.report_template_section
  (template_id, code, heading, guidance, sort_order, is_mandatory, is_recommendation)
SELECT t.id, v.code, v.heading, v.guidance, v.sort_order, v.mandatory, v.recommendation
FROM property.report_template t
JOIN (VALUES
  ('recommendation', 'Recommendation', 'The motion the Mayor puts.', 10, true, true),
  ('minute',         'Mayoral Minute', 'The Mayor''s words.',        20, true, false)
) AS v(code, heading, guidance, sort_order, mandatory, recommendation) ON true
WHERE t.code = 'MAYORAL'
  AND NOT EXISTS (SELECT 1 FROM property.report_template_section s WHERE s.template_id = t.id AND s.code = v.code);

-- ---- 6. The approval chain (§6.3) ------------------------------------------
-- Two stages, and NOT a list of names. Step 1 wants a manager; step 2 wants a
-- position the council has marked as authorising reports AND — when the report
-- carries a number — a purchase delegation on the org chart big enough to cover
-- it. Both facts are read from property.position, which is where a council
-- already maintains them for leave, timesheets and purchasing.
INSERT INTO property.gov_approval_chain (code, name, description, is_default)
SELECT 'STD', 'Standard report approval',
       'Manager review, then authorisation by a position the council has authorised to sign reports. Delegation limits are read from the org chart, not maintained here.',
       true
WHERE NOT EXISTS (SELECT 1 FROM property.gov_approval_chain WHERE code = 'STD');

INSERT INTO property.gov_approval_chain_step
  (chain_id, step_no, name, stage, requires_manager, requires_report_authoriser, min_purchase_limit, skip_when_no_financial_impact)
SELECT ch.id, v.step_no, v.name, v.stage, v.mgr, v.auth, v.limit_amt, v.skip
FROM property.gov_approval_chain ch
JOIN (VALUES
  (1, 'Manager review',          'review',    true,  false, NULL::numeric, false),
  (2, 'Director authorisation',  'authorise', false, true,  NULL::numeric, false)
) AS v(step_no, name, stage, mgr, auth, limit_amt, skip) ON true
WHERE ch.code = 'STD'
  AND NOT EXISTS (SELECT 1 FROM property.gov_approval_chain_step s WHERE s.chain_id = ch.id AND s.step_no = v.step_no);

-- ---- 7. Wire the settings row ----------------------------------------------
UPDATE property.gov_settings s
   SET ruleset_id          = COALESCE(s.ruleset_id, (SELECT id FROM property.governance_ruleset WHERE jurisdiction='NSW')),
       default_template_id = COALESCE(s.default_template_id, (SELECT id FROM property.report_template WHERE code='STD')),
       default_chain_id    = COALESCE(s.default_chain_id, (SELECT id FROM property.gov_approval_chain WHERE code='STD')),
       minute_style        = COALESCE(s.minute_style,
         'Third person, past tense, no adjectives. Name the mover and seconder, state the resolution number, and record the vote. Do not summarise debate beyond what is needed to make the decision intelligible.')
 WHERE s.id = 1;

-- ---- 8. Who may sign a late item -------------------------------------------
-- §6.3 says the GM or their delegate. The flag lives on property.position beside
-- approves_leave and approves_timesheets — one place, so a council that
-- restructures does not have to remember a second list. This grant is a no-op on
-- a clean install (no org chart yet) and correct the moment one is loaded.
UPDATE property.position
   SET approves_late_items = true, authorises_reports = true
 WHERE position_number = 'P0001' AND NOT approves_late_items;

-- Directors authorise reports but do NOT sign late items — that is deliberately
-- kept with the General Manager unless a council delegates it.
UPDATE property.position
   SET authorises_reports = true
 WHERE title ILIKE 'Director%' AND NOT authorises_reports;

-- ---- 9. Permissions ---------------------------------------------------------
/*
 * The module's permissions, and why they are not one view/edit pair.
 *
 *   governance.view          see meetings, agendas and reports
 *   governance.edit          author and edit a report; compile an agenda
 *   governance.delete        delete
 *   governance.review        record a review decision on somebody else's report
 *   governance.authorise     the final sign-off that LOCKS a report
 *   governance.lateitem      sign a late-item exception. Holding this permission
 *                            is NOT sufficient — the signer's POSITION must also
 *                            carry approves_late_items. A permission says which
 *                            button a person may press; a delegation says whose
 *                            signature the Act will accept, and they are not the
 *                            same question.
 *   governance.meeting       run the live meeting: running sheet, resolutions,
 *                            votes, interests, minutes
 *   governance.publish       publish an agenda or minutes to the public. There
 *                            is no un-publish that anybody outside will notice.
 *   governance.confidential  read the content of a confidential report or
 *                            confidential minutes. The sharpest one in the
 *                            module and never granted by default.
 *
 * Granted here rather than in a migration because migrations run BEFORE seeds
 * and the roles this has to reach are created by seed 0003.
 */
INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES
  ('governance_officer', 'Governance Officer',
   'Compiles agendas, runs the meeting, takes the minutes and publishes. Sees confidential items because the confidential business paper is the document they compile.',
   ARRAY['governance.view','governance.edit','governance.review','governance.meeting',
         'governance.publish','governance.confidential','people.view','community.view'], true),
  ('report_author', 'Report Author',
   'A council officer who writes reports to council. Can author, contribute and submit — and nothing else. Cannot review their own report, cannot authorise, cannot publish, and cannot read a confidential report they were not invited to.',
   ARRAY['governance.view','governance.edit'], true),
  ('report_authoriser', 'Report Authoriser (Director)',
   'Reviews and authorises reports to council. Whether a particular report is within this person''s delegation is NOT decided by this role — it is read from their position''s purchase limit on the organisation chart.',
   ARRAY['governance.view','governance.review','governance.authorise','governance.confidential','people.view'], true),
  ('general_manager', 'General Manager',
   'Authorises reports at any level and signs late-item exceptions. The exception still requires the General Manager''s POSITION to carry approves_late_items — a permission is not a delegation.',
   ARRAY['governance.view','governance.review','governance.authorise','governance.lateitem',
         'governance.confidential','governance.publish','people.view'], true)
ON CONFLICT (code) DO NOTHING;

-- An officer who can already be trusted with the module's records gets the
-- ordinary authoring pair. Reviewing, authorising, publishing and — above all —
-- reading confidential items are deliberately NOT granted automatically; they
-- are decisions for whoever administers the council's roles.
UPDATE platform.app_role
   SET permissions = permissions || ARRAY['governance.view','governance.edit']
 WHERE code IN ('records_officer')
   AND NOT ('governance.view' = ANY(permissions))
   AND NOT ('governance.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));

-- Read-only visibility for roles that already read the rest of the council's
-- corporate records. A published agenda is public anyway; the internal view adds
-- the workflow state, and no confidential content, which needs its own grant.
UPDATE platform.app_role
   SET permissions = array_append(permissions, 'governance.view')
 WHERE code IN ('rates_officer')
   AND NOT ('governance.view' = ANY(permissions))
   AND NOT ('governance.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
