-- =============================================================================
-- 0247_allocation_and_range_delete_safety.sql
--
-- DESTROYED IS DESTROYED. The same pass 0243 made over property and disposal,
-- made over cost allocation and the driving range.
--
-- -----------------------------------------------------------------------------
-- THE FAILURE THIS MIGRATION EXISTS TO PREVENT
-- -----------------------------------------------------------------------------
-- A finance officer tidies the Cost Allocation screen and removes a group that
-- is no longer used. `DELETE FROM property.allocation_group` runs with nothing
-- in its way. Every line of every run that group ever produced has its group_id
-- set to NULL, and the journals those runs posted are already in the ledger and
-- cannot be taken back. The council is left holding overhead apportioned across
-- its funds and jobs with no record of the source pool, the basis or the split
-- that produced the figure, which is the first thing an auditor asks about a
-- full cost attribution.
--
-- The product already knows this is wrong and says so in the screen: the group
-- editor carries "Active (included when you run allocations)", `preview` and
-- `run` both honour it, and an inactive group simply stops being used while
-- everything it produced stays readable. That control is the answer. The delete
-- route was written without a guard and never revisited, and the schema agreed
-- with it. Both are closed now, the code so the refusal is readable and the
-- database so it holds even if a future code path forgets.
--
-- -----------------------------------------------------------------------------
-- WHAT EACH ONE BECOMES, AND WHY THAT ONE AND NOT ANOTHER
-- -----------------------------------------------------------------------------
--   allocation_run_line.group_id   SET NULL -> RESTRICT
--       A run line is a posted figure. What survives a SET NULL is `group_code`,
--       a bare string copied at run time, which names the group but cannot say
--       what it drew from or how it split. RESTRICT rather than SET NULL because
--       a run line detached from its group is not a lesser record, it is an
--       unanswerable one.
--
--   allocation_group.cost_driver_id   SET NULL -> RESTRICT
--       The sharpest of the quiet ones. A group whose basis is 'driver' with a
--       NULL driver does not fail: it finds no quantities, computes no weights,
--       contributes no lines, and drops out of the next run in silence, leaving
--       the overhead sitting in the pool account. Nobody is told. A group that
--       has lost its basis must not be runnable, and the way to make sure of
--       that is to refuse the delete that would cause it.
--
--   cost_driver_value.cost_driver_id   CASCADE -> RESTRICT
--       The recorded quantity per account per year IS the driver: headcount,
--       PCs, floor area. It is the measured basis a past allocation was
--       justified by, and a CASCADE takes every year of it at once.
--
-- What is deliberately LEFT as CASCADE: `allocation_group_source` and
-- `allocation_group_target`. Those are the group's own definition, not a record
-- of anything that happened, and they are meaningless without it. Once the three
-- above refuse, a group that has been run cannot be deleted at all, so there is
-- no delete left for them to ride on.
--
-- -----------------------------------------------------------------------------
-- THE DRIVING RANGE: SIX WAYS TO A BAY, EACH WRITTEN TO GIVE WAY
-- -----------------------------------------------------------------------------
-- `deleteBay` guarded on `range_booking` alone, and the other five tables that
-- point at a bay were each written to yield to the delete:
--
--   range_closure.bay_id        CASCADE  -> RESTRICT
--       A closure is the record that the council shut a bay, from when to when,
--       why, and how the customers booked into it were refunded. After the
--       refunds it is the only thing left that explains them.
--
--   range_ball_movement.bay_id  SET NULL -> RESTRICT
--       The prepaid ball ledger, which is append-only and enforced as such by
--       `trg_range_ledger_immutable` BEFORE UPDATE. So the SET NULL never even
--       detaches the row: it raises the ledger's own immutability error out of a
--       DELETE on a different table, in front of the officer, with nothing on
--       screen to connect the two. RESTRICT turns that into a refusal the API
--       can read and explain.
--
--   range_booking.bay_id        SET NULL -> RESTRICT
--   range_lesson.bay_id         SET NULL -> RESTRICT
--       Where a customer was sent and where a coach taught. Both feed the board,
--       the takings and the coach's own history.
--
--   range_coach_availability.bay_id, range_device.bay_id  SET NULL -> RESTRICT
--       A coach's window on a specific coaching bay, and the dispenser standing
--       at one. Detaching either leaves a rule or a machine pointing at nowhere,
--       which reads as a configuration error long after the cause is gone.
--
-- The staff screen keeps the answer that was always right: the bay editor's
-- Status select has "Out of service", which takes the bay off the board and
-- refuses new bookings while every record naming it stays readable. Delete is
-- left reachable ONLY for a bay keyed in error, which is precisely the bay that
-- none of these six tables mentions.
--
-- -----------------------------------------------------------------------------
-- AND THE SAME SHAPE, FOUND WHILE LOOKING: PREVENTION, NOT REPAIR
-- -----------------------------------------------------------------------------
-- Nothing in the product deletes a `range_product` any more. The route that
-- looked like it did only set is_active=false, duplicating the product editor's
-- Active tick box, and it has been removed rather than left saying something it
-- did not mean. That is exactly why these two are worth closing now: the next
-- person to want a product delete will write it from the schema, and the schema
-- currently says a product is disposable.
--
--   range_booking.product_id  SET NULL -> RESTRICT
--   range_voucher.product_id  SET NULL -> RESTRICT
--       What was sold, at what price, for how many balls. A booking that cannot
--       say what was bought is not a lesser record of the sale, and a voucher
--       that cannot say what it entitles the holder to cannot be honoured at the
--       counter. Retiring a product with the Active tick takes it off sale and
--       leaves both intact, which is what a fee schedule change actually needs.
--
-- -----------------------------------------------------------------------------
-- SAFE ON A POPULATED DATABASE
-- -----------------------------------------------------------------------------
-- Every constraint here is dropped and re-added over the SAME columns pointing
-- at the SAME table; only the delete action changes. So every existing row
-- already satisfies the new constraint, by construction, and there is no
-- possibility of adding a constraint over data that violates it.
--
-- They are added NOT VALID and then VALIDATEd as a separate step, which is the
-- difference between a scan under ACCESS EXCLUSIVE (the whole table locked
-- against readers while it runs) and a scan under SHARE UPDATE EXCLUSIVE (staff
-- keep working). `range_booking` and `range_ball_movement` are the two that grow
-- without limit at a busy range, and they are the reason it matters here.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. allocation_run_line, so the posted figure keeps its explanation
-- -----------------------------------------------------------------------------
ALTER TABLE property.allocation_run_line DROP CONSTRAINT IF EXISTS allocation_run_line_group_id_fkey;
ALTER TABLE property.allocation_run_line
  ADD CONSTRAINT allocation_run_line_group_id_fkey
  FOREIGN KEY (group_id) REFERENCES property.allocation_group(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.allocation_run_line VALIDATE CONSTRAINT allocation_run_line_group_id_fkey;

-- -----------------------------------------------------------------------------
-- 2. The cost driver, so a group cannot be left with no basis to split by
-- -----------------------------------------------------------------------------
ALTER TABLE property.allocation_group DROP CONSTRAINT IF EXISTS allocation_group_cost_driver_id_fkey;
ALTER TABLE property.allocation_group
  ADD CONSTRAINT allocation_group_cost_driver_id_fkey
  FOREIGN KEY (cost_driver_id) REFERENCES property.cost_driver(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.allocation_group VALIDATE CONSTRAINT allocation_group_cost_driver_id_fkey;

ALTER TABLE property.cost_driver_value DROP CONSTRAINT IF EXISTS cost_driver_value_cost_driver_id_fkey;
ALTER TABLE property.cost_driver_value
  ADD CONSTRAINT cost_driver_value_cost_driver_id_fkey
  FOREIGN KEY (cost_driver_id) REFERENCES property.cost_driver(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.cost_driver_value VALIDATE CONSTRAINT cost_driver_value_cost_driver_id_fkey;

-- -----------------------------------------------------------------------------
-- 3. The driving range bay: all six ways in, closed together
-- -----------------------------------------------------------------------------
ALTER TABLE property.range_booking DROP CONSTRAINT IF EXISTS range_booking_bay_id_fkey;
ALTER TABLE property.range_booking
  ADD CONSTRAINT range_booking_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_booking VALIDATE CONSTRAINT range_booking_bay_id_fkey;

ALTER TABLE property.range_ball_movement DROP CONSTRAINT IF EXISTS range_ball_movement_bay_id_fkey;
ALTER TABLE property.range_ball_movement
  ADD CONSTRAINT range_ball_movement_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_ball_movement VALIDATE CONSTRAINT range_ball_movement_bay_id_fkey;

ALTER TABLE property.range_closure DROP CONSTRAINT IF EXISTS range_closure_bay_id_fkey;
ALTER TABLE property.range_closure
  ADD CONSTRAINT range_closure_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_closure VALIDATE CONSTRAINT range_closure_bay_id_fkey;

ALTER TABLE property.range_lesson DROP CONSTRAINT IF EXISTS range_lesson_bay_id_fkey;
ALTER TABLE property.range_lesson
  ADD CONSTRAINT range_lesson_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_lesson VALIDATE CONSTRAINT range_lesson_bay_id_fkey;

ALTER TABLE property.range_coach_availability DROP CONSTRAINT IF EXISTS range_coach_availability_bay_id_fkey;
ALTER TABLE property.range_coach_availability
  ADD CONSTRAINT range_coach_availability_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_coach_availability VALIDATE CONSTRAINT range_coach_availability_bay_id_fkey;

ALTER TABLE property.range_device DROP CONSTRAINT IF EXISTS range_device_bay_id_fkey;
ALTER TABLE property.range_device
  ADD CONSTRAINT range_device_bay_id_fkey
  FOREIGN KEY (bay_id) REFERENCES property.range_bay(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_device VALIDATE CONSTRAINT range_device_bay_id_fkey;

-- -----------------------------------------------------------------------------
-- 4. The range product, so what was sold stays legible
-- -----------------------------------------------------------------------------
ALTER TABLE property.range_booking DROP CONSTRAINT IF EXISTS range_booking_product_id_fkey;
ALTER TABLE property.range_booking
  ADD CONSTRAINT range_booking_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES property.range_product(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_booking VALIDATE CONSTRAINT range_booking_product_id_fkey;

ALTER TABLE property.range_voucher DROP CONSTRAINT IF EXISTS range_voucher_product_id_fkey;
ALTER TABLE property.range_voucher
  ADD CONSTRAINT range_voucher_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES property.range_product(id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE property.range_voucher VALIDATE CONSTRAINT range_voucher_product_id_fkey;
