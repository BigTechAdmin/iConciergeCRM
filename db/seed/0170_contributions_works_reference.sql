-- =============================================================================
-- 0170_contributions_works_reference.sql — a works schedule a council can look
-- at, and the four situations the module exists for.
--
-- There is no reference data to ship here. A contributions plan is made by the
-- council after public exhibition and its works schedule is whatever that plan
-- says, so there is no national list of works, no standard apportionment and no
-- prescribed programme horizon for this product to seed. The settings ship with
-- figures the council changes and that is the whole of the configuration.
--
-- What ships instead is DEMONSTRATION DATA, fenced, because the four things a
-- council is asked about contributions are hard to argue about and easy to see:
--
--   (a) a work that has slipped, with the council's reason for slipping it;
--   (b) a work a developer built instead of paying, credited against their levy;
--   (c) a plan whose schedule commits more than the plan will ever collect;
--   (d) money held for years with nothing programmed against it.
-- =============================================================================

-- @demo-begin
DO $$
DECLARE
  plan_a  uuid;
  plan_b  uuid;
  levy_a  uuid;
  w_road  uuid;
  w_park  uuid;
  w_drain uuid;
  w_rbt   uuid;
  wik     uuid;
BEGIN
  SELECT id INTO plan_a FROM property.contribution_plan WHERE code = 'CP2019';
  IF plan_a IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.contribution_work WHERE plan_id = plan_a) THEN RETURN; END IF;

  -- ---- THE SCHEDULE ------------------------------------------------------
  -- Five works across four programme years, with the apportionment and the
  -- nexus written as a council writes them. Note that not one of these is
  -- wholly contribution-funded: a road upgrade serves the new estate and the
  -- existing town, and the plan says what share the contributions carry.
  /* The dates go in WITH the row rather than in an UPDATE afterwards, because
     the table refuses a completed work with no completion date and a commenced
     one with no start date. That constraint is the point: a works schedule
     whose completed items have no dates cannot answer "when did you build it". */
  INSERT INTO property.contribution_work
    (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
     programme_year, apportionment_pct, nexus, status, priority, sort_order, notes,
     commenced_on, completed_on, actual_cost)
  VALUES
    (plan_a, 'RD-01',
     'Widening and kerb and gutter, the eastern approach to the new release area',
     'Roads', 1800000, 1260000, 540000, '2024/25', 70,
     'The release area generates the additional traffic the widening is required for. The existing town '
     || 'retains the benefit of the kerb and gutter, which is why thirty per cent is carried by the council.',
     'completed', 1, 10, 'Demonstration data.',
     current_date - 900, current_date - 700, 1792000)
  RETURNING id INTO w_road;

  INSERT INTO property.contribution_work
    (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
     programme_year, apportionment_pct, nexus, status, priority, sort_order, notes, commenced_on)
  VALUES
    (plan_a, 'OS-01',
     'Neighbourhood park, embellishment and play equipment, the central reserve',
     'Open space', 900000, 900000, 0, '2025/26', 100,
     'The park is provided wholly for the residents of the release area and is sized on the population the '
     || 'plan assumes.',
     'commenced', 2, 20, 'Demonstration data.', current_date - 120)
  RETURNING id INTO w_park;

  -- (a) THE WORK THAT HAS SLIPPED, which is the single most asked-about fact in
  --     contributions. The original programme year stays where it was; the
  --     council's current intention and its REASON sit beside it.
  INSERT INTO property.contribution_work
    (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
     programme_year, revised_year, revised_reason, revised_at, revised_by_name,
     apportionment_pct, nexus, status, priority, sort_order, notes)
  VALUES
    (plan_a, 'DR-01',
     'Trunk drainage and detention basin, the southern catchment',
     'Drainage', 2400000, 1680000, 720000, '2023/24', '2027/28',
     'Deferred twice. The basin cannot be built before the trunk main it discharges to, and that main is in '
     || 'the water utility''s own programme for 2026/27. The council resolved to re-programme rather than '
     || 'build a basin with nowhere to go.',
     now() - interval '200 days', 'Demonstration data',
     70, 'The detention requirement arises from the additional impervious area the release area creates.',
     'deferred', 3, 30, 'Demonstration data.')
  RETURNING id INTO w_drain;

  INSERT INTO property.contribution_work
    (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
     programme_year, apportionment_pct, nexus, status, priority, sort_order, notes)
  VALUES
    (plan_a, 'RD-02',
     'Roundabout at the estate entrance',
     'Roads', 1100000, 1100000, 0, '2026/27', 100,
     'The intersection treatment is required by the traffic the estate generates and serves no existing '
     || 'development.',
     'programmed', 4, 40, 'Demonstration data.')
  RETURNING id INTO w_rbt;

  -- (c) AND THE WORK THAT MAKES THE SCHEDULE UNDELIVERABLE. Programmed, wholly
  --     contribution-funded, and larger than everything the plan is going to
  --     collect. The plan screen says so and the worklist carries it.
  INSERT INTO property.contribution_work
    (plan_id, work_ref, description, category, estimated_cost, contribution_funded, other_funding,
     programme_year, apportionment_pct, nexus, status, priority, sort_order, notes)
  VALUES
    (plan_a, 'CF-01',
     'Community facility, stage one',
     'Community facilities', 4200000, 4200000, 0, '2028/29', 100,
     'The facility is sized on the population the plan assumes and is the largest single item in it.',
     'planned', 5, 50,
     'Demonstration data. This is the item that makes the schedule larger than the plan can fund, which is '
     || 'the position a great many real plans are in and the one the plan screen is built to show.');

  INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_name) VALUES
    (w_road, 'completed', 'Practical completion certified. The asset is on the roads register.', 'Demonstration data'),
    (w_park, 'commenced', 'Contract awarded and site established.', 'Demonstration data'),
    (w_drain, 'revised', 'Re-programmed from 2023/24 to 2027/28 by resolution of the council.', 'Demonstration data');

  -- ---- (b) THE WORK A DEVELOPER BUILT INSTEAD OF PAYING ------------------
  -- Credited against their levy, which is a different fact from a waiver: the
  -- council got what it was collecting for, the schedule is one item closer to
  -- done, and the council's income is lower by the agreed value. Recorded as a
  -- waiver, as it had to be before this build, the council's own figures would
  -- have said it gave the money away.
  /* ---- AND SOME MONEY ACTUALLY RECEIVED --------------------------------
   * The demonstration plan arrived with one UNPAID levy and forty-five thousand
   * dollars of expenditure against it, so the plan position read minus forty-five
   * thousand: a plan that had spent money it never collected. That is not a
   * situation worth demonstrating, and it made the one figure this module exists
   * to produce look like a defect.
   *
   * These go in WITHOUT a general-ledger journal, which is the same shape the
   * existing demonstration levy has. The plan position is computed from the levy
   * and expenditure tables rather than from the ledger, so the demonstration is
   * self-consistent; a journal here would also have broken the planning suite's
   * assertion that the contributions income account holds exactly the one levy
   * that suite pays.
   */
  INSERT INTO property.contribution_levy
    (plan_id, application_id, amount, levied_date, status, paid_date, description)
  SELECT plan_a, NULL, v.amount, current_date - v.age, 'paid', current_date - v.age + 30, v.descr
    FROM (VALUES
      (1450000, 1100, 'Demonstration data: contributions received on the first stage of the release area.'),
      (905000,  540,  'Demonstration data: contributions received on the second stage.')
    ) AS v(amount, age, descr)
   WHERE NOT EXISTS (SELECT 1 FROM property.contribution_levy l
                      WHERE l.plan_id = plan_a AND l.status = 'paid');

  SELECT id INTO levy_a FROM property.contribution_levy WHERE plan_id = plan_a ORDER BY created_at LIMIT 1;
  INSERT INTO property.contribution_wik
    (wik_number, plan_id, levy_id, work_id, description, offered_at, offered_by_name,
     offered_value, agreed_value, accepted_value, status,
     agreed_at, agreed_by_name, delivered_on, accepted_at, accepted_by_name, notes)
  VALUES (meta.next_sequence_value('CONTRIB_WIK_NUMBER'), plan_a, levy_a, w_rbt,
          'The developer constructs the roundabout at the estate entrance to the council''s design, in lieu of '
          || 'the roads component of the contribution.',
          now() - interval '400 days', 'The developer''s project manager',
          1250000, 1100000, 1085000, 'accepted',
          now() - interval '380 days', 'Demonstration data',
          current_date - 90, now() - interval '80 days', 'Demonstration data',
          'Demonstration data. The offered value and the agreed value differ, as they almost always do, and the '
          || 'accepted value differs again because the final certified cost came in under the agreed figure.')
  RETURNING id INTO wik;
  UPDATE property.contribution_work
     SET status = 'completed', commenced_on = current_date - 300, completed_on = current_date - 90,
         actual_cost = 1085000
   WHERE id = w_rbt;
  INSERT INTO property.contribution_work_event (work_id, kind, detail, officer_name) VALUES
    (w_rbt, 'works_in_kind',
     'Delivered by the developer as works in kind and accepted by the council. The levy is credited by the '
     || 'agreed value rather than waived: the council got the work it was collecting for.', 'Demonstration data');

  -- ---- (d) A SECOND PLAN, WITH MONEY HELD AND NOTHING PROGRAMMED ---------
  -- The oldest and most uncomfortable question in contributions: money
  -- collected years ago against a plan whose works have never been programmed.
  INSERT INTO property.contribution_plan (code, name, plan_type, is_active, description)
  VALUES ('CP2008', 'Former Shire s94 Open Space Plan 2008', 's7.11', true,
          'Demonstration data. A plan inherited at amalgamation, with money still held against it and no works '
          || 'programmed. It is here because this is the position a council is asked about and could not answer.')
  ON CONFLICT (code) DO NOTHING
  RETURNING id INTO plan_b;
  IF plan_b IS NULL THEN
    SELECT id INTO plan_b FROM property.contribution_plan WHERE code = 'CP2008';
  END IF;

  INSERT INTO property.contribution_levy
    (plan_id, application_id, amount, levied_date, status, paid_date, description)
  SELECT plan_b, NULL, 186400, current_date - 4200, 'paid', current_date - 4100,
         'Demonstration data: contributions collected under the former shire''s plan and still held.'
   WHERE NOT EXISTS (SELECT 1 FROM property.contribution_levy WHERE plan_id = plan_b);
END $$;
-- @demo-end
