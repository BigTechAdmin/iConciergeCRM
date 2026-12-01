-- =============================================================================
-- 0099_register_authority_affinity.sql
--
-- WHICH AUTHORITY IS RELEVANT TO WHICH REGISTER — the fact a records officer
-- carries in their head, written down.
--
-- ------------------------------------ WHY ------------------------------------
-- Typing "Abandoned Vehicles" on a Service Request Type used to return twelve
-- GA 28 › FLEET MANAGEMENT classes and nothing else — the council's own utes and
-- trucks, offered with a "Use this" button, to a customer-service supervisor who
-- has no reason to know that GA 28 is the authority for the organisation's own
-- administrative records. Migration 0229's header tells that story in full. This
-- file is the data that fixes it.
--
-- Nothing here excludes an authority or chooses a class. It ranks: the classes of
-- an authority marked 'unlikely' for a register still appear in the picker, still
-- carry their retention sentence, and are still selectable — they are simply
-- below the ones that are relevant, and the browse does not open on them.
--
-- ------------------------- WHERE THE OPINIONS COME FROM ----------------------
-- From the authorities' own titles and coverage, not from taste:
--
--   FA450  Functional — LOCAL GOVERNMENT.  The council's core business: planning,
--          regulation, waste, roads, rates, community. That is what a service
--          request, a DA, a permit, a waste booking, a property file and a rate
--          assessment ARE, so it is the baseline 'likely' for every register.
--   GA28   General — ADMINISTRATIVE RECORDS.  The organisation's own housekeeping:
--          personnel, finance, fleet, IT, governance. Baseline 'unlikely',
--          because most LGERP registers hold core business rather than
--          housekeeping — and reversed, register by register, for the registers
--          that ARE housekeeping.
--   GA37   General — RETAILING OF ENERGY.        Not a general-purpose NSW
--   GA40   General — ENERGY TRANSMISSION.        council's business at all.
--   GDA08  Imaged records — an authority about COPIES of records, not about a
--          kind of business record. It never answers "what is this record".
--   GDA17  Patient/client records — for health services.
--
--   FA367 (water and wastewater), FA402 (cultural, recreational and sporting),
--   FA404 (childcare), FA428 (cemeteries and crematoria) get NO baseline row and
--   are therefore neutral: every one of them is genuinely council business, but
--   only for the councils that run that function, so they sit between FA450 and
--   the general authorities rather than competing with FA450 everywhere.
--
-- --------------------------- HOW A COUNCIL CHANGES IT ------------------------
-- Every row ships with `is_shipped = true` and `council_edited = false`, and the
-- insert below never overwrites a row that already exists — so a records manager
-- who disagrees with an opinion here changes the row and keeps the change through
-- every upgrade. Adding a row for an authority this install has not loaded is
-- harmless: it matches nothing and ranks nothing.
-- =============================================================================

/* One statement, so the whole opinion lands or none of it does. `register_code`
 * is written through disposal.normalise_register for the same reason the mapping
 * is: 'assessment' and 'rate_assessment' must not become two rows with one of
 * them filled in. */
INSERT INTO disposal.register_authority_affinity
      (register_code, authority_number, affinity, reason, is_shipped)
SELECT disposal.normalise_register(v.register_code), v.authority_number, v.affinity, v.reason, true
  FROM (VALUES
  -- ===========================================================================
  -- THE BASELINE — register_code NULL, applying to every register that has no
  -- opinion of its own. See migration 0229 for why NULL is meaningful here and
  -- why it needs its own partial unique index.
  -- ===========================================================================
  (NULL::text, 'FA450', 'likely',
   'FA450 is the functional authority for LOCAL GOVERNMENT — the council''s own core business, which is what almost every register in LGERP holds.'),
  (NULL, 'GA28', 'unlikely',
   'GA 28 covers the organisation''s ADMINISTRATIVE records — personnel, finance, fleet, IT. A resident-facing record is core business, not housekeeping, so GA 28 classes rank below FA450 unless this register says otherwise.'),
  (NULL, 'GA37', 'unlikely',
   'GA 37 covers the retailing of energy and associated services, which is not a general-purpose NSW council''s business.'),
  (NULL, 'GA40', 'unlikely',
   'GA 40 covers energy transmission and distribution services, which is not a general-purpose NSW council''s business.'),
  (NULL, 'GDA08', 'unlikely',
   'GDA 8 is about IMAGED records — what may be done with a copy once the original is digitised. It never answers "what kind of record is this", so it should not be ranked as though it did.'),
  (NULL, 'GDA17', 'unlikely',
   'GDA 17 covers patient and client records held by health services, not a council''s registers.'),

  -- ===========================================================================
  -- THE REGISTERS THAT REALLY ARE ADMINISTRATIVE RECORDS.
  --
  -- This is the exact mirror of the abandoned-vehicles case: a personnel file, a
  -- position, an approval, a timesheet and a WHS incident are the organisation's
  -- own housekeeping, GA 28 is precisely the authority for them, and FA450 has
  -- nothing to say about any of them. Ranking FA450 first here would be the same
  -- mistake pointed the other way.
  -- ===========================================================================
  ('hr_employee', 'GA28', 'likely',
   'A personnel file is the organisation''s own administrative record. GA 28 › PERSONNEL is the authority that covers it.'),
  ('hr_employee', 'FA450', 'unlikely',
   'FA450 covers the council''s local-government FUNCTIONS. Employing people is not one of them — it is administration, and GA 28 covers it.'),
  ('hr_position', 'GA28', 'likely',
   'Establishing and grading a position is administration of the organisation itself, which is GA 28 › PERSONNEL.'),
  ('hr_position', 'FA450', 'unlikely',
   'FA450 covers the council''s local-government functions, not its own establishment and staffing.'),
  ('hr_approval', 'GA28', 'likely',
   'Leave, higher duties and similar staff approvals are GA 28 › PERSONNEL records.'),
  ('hr_approval', 'FA450', 'unlikely',
   'FA450 covers the council''s local-government functions, not internal staff approvals.'),
  ('timesheet', 'GA28', 'likely',
   'Time and attendance records are GA 28 › PERSONNEL, and their retention runs from the payroll rules rather than from any council function.'),
  ('timesheet', 'FA450', 'unlikely',
   'FA450 has no class for the organisation''s own time and attendance records.'),
  ('whs_incident', 'GA28', 'likely',
   'Work health and safety records of the organisation''s own staff and premises are GA 28. The long retentions that matter most (exposure and serious injury) are there and nowhere else.'),
  ('whs_incident', 'FA450', 'unlikely',
   'FA450 covers the council''s local-government functions. A staff injury at a council depot is a WHS record of the employer, which GA 28 covers.'),

  -- ===========================================================================
  -- THE REGISTERS WHERE NEITHER AUTHORITY DOMINATES.
  --
  -- 'neutral' is a written-down opinion that there is no opinion, and it exists
  -- so a register can CANCEL the baseline rather than only reverse it. Without
  -- it, GA 28 would stay 'unlikely' on these registers and the honest answer —
  -- "it depends what the asset is" — could not be expressed at all.
  -- ===========================================================================
  ('asset', 'GA28', 'neutral',
   'It depends what the asset is. A road or a building is FA450 › ROADS AND TRANSPORT or LAND AND PROPERTY; a ute or a photocopier is GA 28 › FLEET MANAGEMENT or EQUIPMENT AND STORES. Neither authority is ranked ahead of the other here.'),
  ('knowledge_base', 'GA28', 'neutral',
   'A knowledge base article may be a procedure for a council function (FA450) or for the organisation''s own administration (GA 28 › INFORMATION MANAGEMENT). Neither is ranked first.'),
  ('customer', 'GA28', 'neutral',
   'A customer file may hold correspondence about any council function, and GA 28 › GOVERNMENT RELATIONS AND COMMUNITY covers general correspondence. FA450 stays likely; GA 28 is not pushed down.'),

  -- ===========================================================================
  -- THE FUNCTION-SPECIFIC FUNCTIONAL AUTHORITIES, where the register is that
  -- function. These raise an authority that is neutral everywhere else, and they
  -- do NOT lower FA450 — a council venue booking is genuinely both.
  -- ===========================================================================
  ('venue_booking', 'FA402', 'likely',
   'FA402 is the functional authority for CULTURAL, RECREATIONAL AND SPORTING INSTITUTIONS — halls, sportsgrounds, community centres, which is what a venue booking is against.')
  ) AS v(register_code, authority_number, affinity, reason)
    /* No conflict target is named on purpose: the two partial unique indexes are
     * two different shapes (register+authority, and authority alone for the
     * baseline) and ON CONFLICT can only name one. DO NOTHING lets whichever one
     * applies do the work, which makes a re-seed idempotent and — deliberately —
     * makes it leave every existing row exactly as the council has it. A council
     * that has changed an affinity keeps the change; the price is that a
     * re-worded `reason` in a later LGERP does not overwrite the shipped wording
     * already in the database, which is the right way round for a table whose
     * whole purpose is to be arguable. */
    ON CONFLICT DO NOTHING;
