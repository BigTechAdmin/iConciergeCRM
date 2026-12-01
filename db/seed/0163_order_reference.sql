-- =============================================================================
-- 0163_order_reference.sql — the order catalogue a council confirms, and the
-- one fee this module raises.
--
-- =============================================================================
-- WHY EVERY ROW HERE SHIPS UNCONFIRMED, WHICH IS THE WHOLE ARGUMENT
-- =============================================================================
-- An order names the provision it is given under, on its face, and a provision
-- that is wrong is an order set aside. Provisions are renumbered by amending
-- Acts, orders are added and removed, and the Environmental Planning and
-- Assessment Act's development control orders were moved wholesale into
-- Schedule 5 in 2018. So a product that shipped a citation as fact would be
-- asserting law it cannot know is current, on a document somebody relies on,
-- in a council it has never met.
--
-- The answer is the same one the offence catalogue in seed 0158 reached about
-- penalty amounts, and it is reached here for a stronger reason. Every row
-- ships with `confirmed_at` NULL, AN ORDER CANNOT BE GIVEN FROM AN UNCONFIRMED
-- ROW, and a row cannot be confirmed without a provision on it. One tick per
-- row, done once by somebody at the council who is entitled to say what the
-- council's power is, and from then on the citation on every order is the
-- council's own.
--
-- WHICH ROWS CARRY A PROVISION AND WHICH DO NOT
-- -----------------------------------------------------------------------------
-- The rows below fall into two groups and the difference is deliberate.
--
-- Some carry a provision, because it is on the public record in terms that can
-- be quoted: the Environmental Planning and Assessment Act 1979 keeps
-- development control orders in Schedule 5, with the general orders in Part 1,
-- fire safety orders in Part 2 and brothel closure orders in Part 3.
--
-- The rest carry NO PROVISION, and that is not an omission. They name the
-- SUBJECT a council gives orders about, which is what an officer looks for when
-- they open the screen, and the council enters the provision from the Act as in
-- force. A guess would be worse than a blank: a blank cannot be confirmed and
-- therefore cannot produce an order, while a wrong citation would sail through
-- and reach a document.
--
-- NOTICE REQUIRED DEFAULTS TO TRUE ON EVERY ROW, including the ones where an
-- exemption may well apply. The safe answer is the default and the council
-- narrows it, because the cost of requiring a notice that was not needed is a
-- fortnight and the cost of skipping one that was is the order.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE ONE FEE
-- ---------------------------------------------------------------------------
/* Not an adopted fee and not a penalty: a debt for work the council carried out
   because somebody did not. So there is no schedule amount to enter and the
   amount on each charge is what the work actually cost, which is why the module
   builds the charge from the recorded cost rather than from a fee schedule.
   The fee row exists so the charge lands in a module on the Fees and Charges
   screen, so it posts to the account a council chooses, and so THE GST
   TREATMENT IS THE COUNCIL'S DECISION rather than this product's. It ships
   `gst_free` and a council's finance team changes it if their advice differs.

   `allow_waiver` is TRUE. A council does write off a recovery, usually when the
   person has done the work after all, and it is entitled to. */
INSERT INTO property.fee (fee_code, name, module_code, fee_kind, gst_treatment, is_statutory, allow_waiver, is_active, description)
SELECT 'ORD_WORK_RECOVERY', 'Recovery of the cost of work carried out by the council', 'orders', 'flat',
       'gst_free', false, true, true,
       'Raised at the amount the work actually cost, so there is no figure to enter against a financial year here. '
       || 'The GST treatment is the council''s own decision and ships gst_free; change it if your advice differs. '
       || 'This is the charge raised where an order was not complied with, the council had the work done, and the '
       || 'cost is recovered from the person the order was given to.'
 WHERE NOT EXISTS (SELECT 1 FROM property.fee f WHERE f.fee_code = 'ORD_WORK_RECOVERY');

UPDATE property.fee f SET module_id = m.id
  FROM property.fee_module m
 WHERE m.code = 'orders' AND f.module_code = 'orders' AND f.module_id IS NULL;

-- ---------------------------------------------------------------------------
-- 2. THE CATALOGUE
-- ---------------------------------------------------------------------------
/* Ordered so that an officer scanning the list finds the subject rather than
   the Act: the development control orders first because they are the ones whose
   provision ships, then the subjects a council most often orders about. */
INSERT INTO property.order_type
  (code, name, act, provision, requires_what, circumstances, notice_required,
   default_representation_days, default_comply_days, guidance, seq)
SELECT v.code, v.name, v.act, v.provision, v.requires_what, v.circumstances, true,
       v.rep_days, v.comply_days, v.guidance, v.seq
  FROM (VALUES
    -- ---- The development control orders, whose Schedule and Part are quotable
    ('DCO_GENERAL', 'Development control order (general)', 'epa_act', 'Sch 5 Part 1',
     'Whatever the terms of the order require: to stop work, to demolish or remove, to restore, to cease a use, to repair, '
     || 'or to do or refrain from doing a thing specified in the order.',
     'The circumstances are set out in the table in Part 1 of Schedule 5. The one in front of the officer has to be '
     || 'the one named in the grounds on the order.',
     14, 28,
     'The general development control order. Schedule 5 keeps the orders in tables in Parts 1 to 3, and the notice of '
     || 'intention step is clause 8: the proposed terms, the period for compliance, and a statement that the person '
     || 'may make representations. Clause 6(2) excuses the natural justice requirements where the order is given in an '
     || 'emergency, which in this product is the emergency path and demands the grounds in writing. Reasons are '
     || 'required at the time the order is given, under clause 5. Enter the Part 1 item number against this row, or '
     || 'copy it per subject into rows of your own.', 10),

    ('DCO_STOP_WORK', 'Stop work order', 'epa_act', 'Sch 5 Part 1',
     'To stop work immediately.',
     'Work being carried out in a manner that the consent authority considers it should stop.',
     14, 1,
     'The order that is almost always given in an emergency, because by the time a fortnight of representations has '
     || 'run the thing being stopped has happened. Give it on the emergency path, state the grounds, and serve it. '
     || 'The compliance period on a stop work order is immediate, which is why this row defaults to one day rather '
     || 'than to the council''s usual period.', 20),

    ('DCO_FIRE_SAFETY', 'Fire safety order', 'epa_act', 'Sch 5 Part 2',
     'To do the work or take the measures the order specifies to make a building safe in the event of fire.',
     'The circumstances are in the table in Part 2 of Schedule 5.',
     14, 28,
     'Part 2 of Schedule 5 holds the fire safety orders separately from the general ones. The annual fire safety '
     || 'statement register is a different thing again and is not this module.', 30),

    ('DCO_BROTHEL', 'Brothel closure order', 'epa_act', 'Sch 5 Part 3',
     'To cease using premises as a brothel.',
     'The circumstances are in the table in Part 3 of Schedule 5.',
     14, 28,
     'Part 3 of Schedule 5. Kept in the catalogue because it exists and because a council that has to give one should '
     || 'not be entering the order type under pressure.', 40),

    -- ---- The subjects, with the provision for the council to enter
    ('LG_UNHEALTHY_LAND', 'Land in an unhealthy or unsafe condition', 'lg_act', NULL,
     'To do or to stop doing the things the order specifies so that the land is put into, or kept in, a safe or '
     || 'healthy condition.',
     'Land that is not in a safe or healthy condition.',
     14, 28,
     'The order a council gives most often, and the one whose provision you should enter first. It is in the table of '
     || 'orders in the Local Government Act 1993; enter the order number from the Act as in force before confirming '
     || 'this row.', 100),

    ('LG_WASTE_RESIDENTIAL', 'Remove or dispose of waste on residential premises', 'lg_act', NULL,
     'To remove or dispose of waste that is on residential premises, or to refrain from keeping waste on them.',
     'Waste on residential premises that is or is likely to become a health risk.',
     14, 21,
     'CHECK THE EXEMPTION ON THIS ONE BEFORE YOU CONFIRM IT. The order for waste on residential premises carries its '
     || 'own exemption from the notice of intention requirement, which is what made it usable in Bobolas v Waverley '
     || 'Council [2012] NSWCA 126. This row ships with a notice REQUIRED, because that is the safe default; if your '
     || 'reading of the Act as in force is that the exemption applies, clear the tick and say under what. '
     || 'And note the other half of that case: the entry that let the council actually clear the rubbish was '
     || 'authorised by orders of the Land and Environment Court, not by the order itself.', 110),

    ('LG_DILAPIDATED', 'Repair or demolish a dilapidated building or structure', 'lg_act', NULL,
     'To demolish, repair or make structurally sound a building or structure the order specifies.',
     'A building or structure that is or is likely to become a danger to the public or that is dilapidated.',
     14, 28, 'Enter the order number from the Act as in force.', 120),

    ('LG_ANIMALS', 'Keeping of animals on premises', 'lg_act', NULL,
     'To stop keeping animals on the premises, or to reduce their number, or to keep them differently.',
     'Animals kept on premises that are of an inappropriate kind or number, or are kept inappropriately.',
     14, 28,
     'The order considered in McCudden v Cowra Shire Council [2016] NSWLEC 14, where the Court held that an order '
     || 'lacking sufficient reasons is unlawful and that reasons which merely recite the circumstances enlivening the '
     || 'power are at the edge of sufficient. The lesson for this row is the reasons box: write why the council '
     || 'decided to give the order, not only what made it available. '
     || 'This is NOT the dangerous dog declaration, which is its own process in Companion Animals.', 130),

    ('LG_FOOD_PREMISES', 'Clean or repair food premises', 'lg_act', NULL,
     'To clean, repair, alter or stop using premises where food is prepared, stored or sold.',
     'Food premises that are not clean, or are not in a condition in which food can safely be handled.',
     14, 14,
     'Usually given after an inspection, and usually with a short period. The inspection itself belongs in the food '
     || 'and health inspection program; the order belongs here. Enter the provision from whichever Act your council '
     || 'gives it under, which may be the Food Act rather than the Local Government Act. Set this row''s Act to '
     || '"Another Act" if so.', 140),

    ('LG_SWIMMING_POOL', 'Fence or make safe a swimming pool', 'other', NULL,
     'To erect, repair or alter a barrier around a swimming pool, or to stop using the pool until it is done.',
     'A swimming pool that is not surrounded by a compliant barrier.',
     14, 21,
     'Usually under the Swimming Pools Act 1992 rather than the Local Government Act, which is why this row ships as '
     || '"Another Act". The pool barrier REGISTER is a different thing and is not this module. '
     || 'Where a child can get to an unfenced pool this is an emergency, and the emergency path is there for it.', 150),

    ('LG_FOOTWAY', 'Remove an obstruction from a public place', 'lg_act', NULL,
     'To remove a thing from a road, footway or other public place, or to stop placing things there.',
     'An article, structure or thing in a public place without approval, or obstructing it.',
     14, 14, 'Enter the provision from the Act as in force.', 160),

    ('LG_OVERGROWN', 'Clear overgrown or fire-prone vegetation', 'lg_act', NULL,
     'To clear or maintain vegetation on land the order specifies.',
     'Vegetation on land that is overgrown, harbouring vermin, or a bush fire hazard.',
     14, 28,
     'Check which instrument this council uses. A bush fire hazard reduction notice is given under the Rural Fires '
     || 'Act by the Commissioner or a council with the function delegated, which is a different power from an order '
     || 'under the Local Government Act, and the notice period and the appeal differ. If your council gives the Rural '
     || 'Fires Act notice, set this row''s Act to "Another Act" and enter that provision.', 170),

    ('LG_DRAINAGE', 'Connect, repair or stop using drainage or plumbing', 'lg_act', NULL,
     'To connect premises to the council''s system, or to repair, alter or stop using drainage or plumbing work.',
     'Drainage or plumbing that is defective, unconnected, or discharging where it should not.',
     14, 28, 'Enter the provision from the Act as in force.', 180),

    ('LG_TREE', 'Tree or vegetation order', 'other', NULL,
     'To do or to stop doing a thing in relation to a tree, as the order specifies.',
     'A tree that is dangerous, or vegetation being removed or damaged without approval.',
     14, 28,
     'KEPT SEPARATE FROM THE OTHERS FOR A RECORDS REASON, not a legal one. Tree preservation notifications and orders '
     || 'are their own class in the disposal authority, FA450-12.04, and are kept for seven years after the tree is '
     || 'removed OR seven years after the order is superseded, whichever is longer, rather than seven years after the '
     || 'matter finished. A council that files tree orders with the rest of this register has given itself permission '
     || 'to destroy them early. Give this type its own document type in the records classification map.', 190),

    ('LG_HERITAGE', 'Heritage or interim conservation order matter', 'other', NULL,
     'To do or to stop doing a thing in relation to a heritage item, as the order specifies.',
     'Work affecting a heritage item or a place subject to a conservation order.',
     14, 28,
     'SEPARATE FOR THE SAME RECORDS REASON as the tree row. Interim conservation orders are FA450-15.02 and are kept '
     || 'for seven years after the order expires or is terminated, and the KEY heritage records in FA450-15.01 are '
     || 'required as State archives. Neither sentence is the one the rest of this register gets.', 200)
  ) AS v(code, name, act, provision, requires_what, circumstances, rep_days, comply_days, guidance, seq)
 WHERE NOT EXISTS (SELECT 1 FROM property.order_type t WHERE t.code = v.code);

-- ---------------------------------------------------------------------------
-- 3. THE COUNCIL'S SETTINGS
-- ---------------------------------------------------------------------------
/* The two wordings ship with the council's own blanks left blank, and the
   appeal window is deliberately NOT given a number. See the migration header:
   an order printed with an appeal period this product invented would be worse
   than one that says nothing. An appeal against an order goes to the Land and
   Environment Court in Class 1 of its jurisdiction; the time to lodge it is in
   the Act and the figure a council prints is the council's own. */
UPDATE property.order_settings
   SET recovery_wording = COALESCE(recovery_wording,
         'If the work required by this order is not carried out by the date shown, the council may carry out the work '
         || 'and recover the cost of doing so from you.')
 WHERE id = 1;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean`
-- ---------------------------------------------------------------------------
-- 4. DEMONSTRATION DATA
-- ---------------------------------------------------------------------------
/* Three matters at three points in their life, so the register, the worklist
   and the drawer all open with something in them, and so the three states a
   council actually asks about are each on screen: one where the notice has gone
   out and the period is still open, one given and overdue, and one where the
   council considered the representations and decided NOT to give the order.
   That last one is the state a product usually cannot show.

   THE CATALOGUE ROWS ARE STILL UNCONFIRMED. These matters exist so the screens
   have life in them; a council's own first order has to go through the
   confirmation like everybody else's, and the demonstration data does not get
   to skip it. The three rows below carry their provision in the snapshot
   because the matter records what the document said, which is exactly the
   distinction this module is built on. */
DO $$
DECLARE t_animals uuid; t_pool uuid; t_waste uuid;
        p1 uuid; p2 uuid; cust uuid; oid uuid;
BEGIN
  SELECT id INTO t_animals FROM property.order_type WHERE code = 'LG_ANIMALS';
  SELECT id INTO t_pool    FROM property.order_type WHERE code = 'LG_SWIMMING_POOL';
  SELECT id INTO t_waste   FROM property.order_type WHERE code = 'LG_WASTE_RESIDENTIAL';
  SELECT id INTO p1 FROM property.property WHERE formatted_address IS NOT NULL ORDER BY property_number LIMIT 1;
  SELECT id INTO p2 FROM property.property WHERE formatted_address IS NOT NULL
     AND id <> COALESCE(p1, '00000000-0000-0000-0000-000000000000'::uuid)
   ORDER BY property_number LIMIT 1;
  SELECT id INTO cust FROM property.customer ORDER BY created_at LIMIT 1;
  IF t_animals IS NULL OR p1 IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM property.regulatory_order) THEN RETURN; END IF;

  /* (a) A notice of intention served three days ago, representations still open.
     THE PROVISION IN THE SNAPSHOT IS ONE THAT CAN BE QUOTED. Order 18 of the
     s124 table is the keeping of animals, which is the order the Land and
     Environment Court was reading in McCudden v Cowra Shire Council [2016]
     NSWLEC 14. Demonstration data in this product does not carry a citation
     that cannot be pointed at, for the same reason the catalogue ships with
     most of its provisions blank. */
  INSERT INTO property.regulatory_order
    (order_number, order_type_id, stage, act, provision, requires_what, property_id, location_text,
     customer_id, recipient_name, recipient_kind, recipient_role, recipient_address,
     grounds, proposed_terms, proposed_comply_by, intention_served_at, representations_close_on, notes)
  VALUES (meta.next_sequence_value('ORDER_NUMBER'), t_animals, 'intention', 'lg_act', 's124 order 18',
     'To stop keeping animals on the premises, or to reduce their number, or to keep them differently.',
     p1, (SELECT formatted_address FROM property.property WHERE id = p1),
     cust, 'The occupier of the premises', 'person', 'occupier',
     (SELECT formatted_address FROM property.property WHERE id = p1),
     'Twenty-two roosters kept in the rear yard of a residential allotment, inspected on two occasions, crowing from four in the morning and attracting vermin.',
     'Reduce the number of poultry kept at the premises to no more than ten birds, none of them roosters, and keep them at least four and a half metres from any dwelling.',
     current_date + 28, now() - interval '3 days', current_date + 11,
     'Notice of intention served by post. Representations close in eleven days.')
  RETURNING id INTO oid;
  INSERT INTO property.order_event (order_id, kind, detail, officer_name) VALUES
    (oid, 'created', 'Matter opened after the second inspection.', 'Demonstration data'),
    (oid, 'intention_served', 'Notice of intention served by post on the owner. Representations close '
      || to_char(current_date + 11, 'DD Mon YYYY') || '.', 'Demonstration data');
  INSERT INTO property.order_service (order_id, what, served_on_name, served_on_role, service_address, served_date, method, served_by_name)
  VALUES (oid, 'intention', 'The occupier of the premises', 'occupier',
    (SELECT formatted_address FROM property.property WHERE id = p1), current_date - 3, 'post', 'Demonstration data');

  -- (b) An order given and now overdue, with one inspection finding part compliance.
  IF t_pool IS NOT NULL AND p2 IS NOT NULL THEN
    INSERT INTO property.regulatory_order
      (order_number, order_type_id, stage, compliance, act, provision, requires_what, property_id, location_text,
       recipient_name, recipient_kind, recipient_role, recipient_address, grounds, terms, reasons,
       proposed_terms, intention_served_at, representations_close_on, representation_outcome,
       representation_decided_at, given_at, given_by_name, comply_by, notes)
    VALUES (meta.next_sequence_value('ORDER_NUMBER'), t_pool, 'given', 'part_complied', 'other', 'Swimming Pools Act 1992',
       'To erect, repair or alter a barrier around a swimming pool, or to stop using the pool until it is done.',
       p2, (SELECT formatted_address FROM property.property WHERE id = p2),
       'The owner of the premises', 'person', 'owner', (SELECT formatted_address FROM property.property WHERE id = p2),
       'The pool barrier gate does not self-close and the gap beneath the eastern panel exceeds the standard.',
       'Repair the gate so that it self-closes and self-latches, and close the gap beneath the eastern panel, so that the barrier complies with the standard.',
       'A barrier that does not self-close gives no protection at all to a small child, and the council is not satisfied that the pool can be used safely until it does. The owner''s representations were considered and the period for compliance was extended from fourteen days to twenty-one to allow the fencing contractor to attend.',
       'Repair the gate so that it self-closes and self-latches, and close the gap beneath the eastern panel.',
       now() - interval '50 days', current_date - 36, 'as_proposed', now() - interval '36 days',
       now() - interval '35 days', 'Demonstration data', current_date - 14,
       'Given after representations were considered. Now past its compliance date with the gate still not self-closing.')
    RETURNING id INTO oid;
    INSERT INTO property.order_event (order_id, kind, detail, officer_name) VALUES
      (oid, 'created', 'Matter opened after a pool barrier inspection.', 'Demonstration data'),
      (oid, 'intention_served', 'Notice of intention served personally on the owner.', 'Demonstration data'),
      (oid, 'decided', 'Representations considered. The order is given in the terms proposed.', 'Demonstration data'),
      (oid, 'given', 'Order given and served personally.', 'Demonstration data'),
      (oid, 'inspected', 'Re-inspected: the gap beneath the eastern panel has been closed, the gate still does not self-close.', 'Demonstration data');
    INSERT INTO property.order_service (order_id, what, served_on_name, served_on_role, service_address, served_date, method, served_by_name) VALUES
      (oid, 'intention', 'The owner of the premises', 'owner', (SELECT formatted_address FROM property.property WHERE id = p2), current_date - 50, 'personal', 'Demonstration data'),
      (oid, 'order',     'The owner of the premises', 'owner', (SELECT formatted_address FROM property.property WHERE id = p2), current_date - 35, 'personal', 'Demonstration data');
    INSERT INTO property.order_representation (order_id, made_by_name, channel, made_at, detail, considered_at, considered_by_name, consideration_note)
    VALUES (oid, 'The owner of the premises', 'post', now() - interval '40 days',
      'The owner says the fencing contractor cannot attend for three weeks and asks for longer than fourteen days.',
      now() - interval '36 days', 'Demonstration data',
      'Considered. The request is reasonable and the period for compliance is set at twenty-one days rather than fourteen.');
    INSERT INTO property.order_inspection (order_id, inspected_on, officer_name, found, detail)
    VALUES (oid, current_date - 7, 'Demonstration data', 'part_complied',
      'The gap beneath the eastern panel has been closed. The gate still does not self-close from any position.');
  END IF;

  -- (c) A notice of intention where the council decided NOT to give the order.
  IF t_waste IS NOT NULL THEN
    INSERT INTO property.regulatory_order
      (order_number, order_type_id, stage, act, provision, requires_what, property_id, location_text,
       recipient_name, recipient_kind, recipient_role, grounds, proposed_terms,
       intention_served_at, representations_close_on, representation_outcome, representation_decided_at,
       not_given_at, not_given_reason, notes)
    VALUES (meta.next_sequence_value('ORDER_NUMBER'), t_waste, 'not_given', 'lg_act', 's124 order 22A',
       'To remove or dispose of waste that is on residential premises, or to refrain from keeping waste on them.',
       p1, (SELECT formatted_address FROM property.property WHERE id = p1),
       'The occupier of the premises', 'person', 'occupier',
       'Waste reported as accumulating at the side of the dwelling.',
       'Remove all waste from the side of the dwelling.',
       now() - interval '30 days', current_date - 16, 'not_given', now() - interval '15 days',
       now() - interval '15 days',
       'The occupier had already removed the waste before the notice was served, which an inspection on the day the representations closed confirmed. There is nothing for an order to require.',
       'Kept in the register because the council has to be able to say what it did about a report it received.')
    RETURNING id INTO oid;
    INSERT INTO property.order_event (order_id, kind, detail, officer_name) VALUES
      (oid, 'created', 'Matter opened on a report from a member of the public.', 'Demonstration data'),
      (oid, 'intention_served', 'Notice of intention served by post.', 'Demonstration data'),
      (oid, 'representation', 'The occupier telephoned to say the waste had already gone.', 'Demonstration data'),
      (oid, 'not_given', 'Representations considered and an inspection carried out. No order is given.', 'Demonstration data');
    INSERT INTO property.order_representation (order_id, made_by_name, channel, made_at, detail, considered_at, considered_by_name, consideration_note)
    VALUES (oid, 'The occupier of the premises', 'telephone', now() - interval '20 days',
      'The occupier says the waste was removed the week before the notice arrived and asks why they have been sent one.',
      now() - interval '15 days', 'Demonstration data',
      'Considered, and an inspection on the day the period closed confirmed it. No order is given.');
  END IF;
END $$;
-- @demo-end
