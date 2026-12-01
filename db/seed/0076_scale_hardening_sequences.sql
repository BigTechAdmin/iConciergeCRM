-- =============================================================================
-- 0076_scale_hardening_sequences.sql
--
-- Advance the operational reference sequences introduced in migration 0179 past
-- anything the sample data has just inserted.
--
-- Why this has to exist as a SEED and not only as part of the migration:
-- migrations run BEFORE seeds. On a fresh install, 0179 seeds each sequence from
-- an empty table (so it starts at 1), and the demo seeds then insert
-- approval requests APR-0001, APR-0002, … Without this file the first approval
-- raised through the application would be handed APR-0002 and collide with a row
-- the sample data already created — the very failure the sequences were
-- introduced to prevent.
--
-- On an existing council database the migration has already seeded these from
-- real data; GREATEST() means running this afterwards can only ever move a
-- sequence forward, never back, so it is safe and idempotent either way.
-- =============================================================================
DO $$
DECLARE
    v_max bigint;
BEGIN
    SELECT COALESCE(max((regexp_replace(reference, '^APR-', ''))::bigint), 0) INTO v_max
      FROM property.approval_request WHERE reference ~ '^APR-[0-9]+$';
    PERFORM setval('meta.seq_approval_request', GREATEST((SELECT last_value FROM meta.seq_approval_request), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^HRF-', ''))::bigint), 0) INTO v_max
      FROM property.hr_form_submission WHERE reference ~ '^HRF-[0-9]+$';
    PERFORM setval('meta.seq_hr_form_submission', GREATEST((SELECT last_value FROM meta.seq_hr_form_submission), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^WHS-', ''))::bigint), 0) INTO v_max
      FROM property.whs_incident WHERE reference ~ '^WHS-[0-9]+$';
    PERFORM setval('meta.seq_whs_incident', GREATEST((SELECT last_value FROM meta.seq_whs_incident), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^JR-', ''))::bigint), 0) INTO v_max
      FROM property.job_requisition WHERE reference ~ '^JR-[0-9]+$';
    PERFORM setval('meta.seq_job_requisition', GREATEST((SELECT last_value FROM meta.seq_job_requisition), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^APP-', ''))::bigint), 0) INTO v_max
      FROM property.application WHERE reference ~ '^APP-[0-9]+$';
    PERFORM setval('meta.seq_application', GREATEST((SELECT last_value FROM meta.seq_application), v_max, 1));

    -- Employee numbers are emitted as E#### by one path and E###### by another;
    -- both draw on this one sequence, so it must clear the widest value present.
    SELECT COALESCE(max((regexp_replace(employee_number, '^E', ''))::bigint), 0) INTO v_max
      FROM property.employee WHERE employee_number ~ '^E[0-9]+$';
    PERFORM setval('meta.seq_employee_number', GREATEST((SELECT last_value FROM meta.seq_employee_number), v_max, 1));

    SELECT COALESCE(max((regexp_replace(position_number, '^P', ''))::bigint), 0) INTO v_max
      FROM property.position WHERE position_number ~ '^P[0-9]+$';
    PERFORM setval('meta.seq_position_number', GREATEST((SELECT last_value FROM meta.seq_position_number), v_max, 1));

    SELECT COALESCE(max((regexp_replace(reference, '^LOAN', ''))::bigint), 0) INTO v_max
      FROM property.borrowing WHERE reference ~ '^LOAN[0-9]+$';
    PERFORM setval('meta.seq_borrowing', GREATEST((SELECT last_value FROM meta.seq_borrowing), v_max, 1));

    -- Pay runs are PR-<year>-<counter>: the counter restarts conceptually per
    -- year but the sequence does not, so clear the highest counter seen in any
    -- year rather than trying to reproduce the numbering.
    SELECT COALESCE(max((regexp_replace(reference, '^PR-[0-9]{4}-', ''))::bigint), 0) INTO v_max
      FROM property.pay_run WHERE reference ~ '^PR-[0-9]{4}-[0-9]+$';
    PERFORM setval('meta.seq_pay_run', GREATEST((SELECT last_value FROM meta.seq_pay_run), v_max, 1));

    -- Range bookings, lessons, enrolments and orders all draw on ONE sequence
    -- with different prefixes, so it must clear the highest trailing number
    -- across every one of those series — not the count, which would leave a
    -- gap-free series colliding on its very next value.
    SELECT COALESCE(GREATEST(
             (SELECT max((substring(reference from '[0-9]+$'))::bigint) FROM property.range_booking   WHERE reference ~ '[0-9]+$'),
             (SELECT max((substring(reference from '[0-9]+$'))::bigint) FROM property.range_lesson    WHERE reference ~ '[0-9]+$'),
             (SELECT max((substring(reference from '[0-9]+$'))::bigint) FROM property.range_enrolment WHERE reference ~ '[0-9]+$'),
             (SELECT max((substring(reference from '[0-9]+$'))::bigint) FROM property.range_order     WHERE reference ~ '[0-9]+$'),
             (SELECT max((substring(code      from '[0-9]+$'))::bigint) FROM property.range_voucher   WHERE code      ~ '[0-9]+$')
           ), 0) INTO v_max;
    PERFORM setval('meta.seq_range_ref', GREATEST((SELECT last_value FROM meta.seq_range_ref), v_max, 1));

    SELECT COALESCE(count(*), 0) INTO v_max FROM property.org_unit;
    PERFORM setval('meta.seq_org_unit', GREATEST((SELECT last_value FROM meta.seq_org_unit), v_max, 1));
EXCEPTION WHEN undefined_table OR undefined_column THEN
    -- A database that predates one of these modules: the sequence exists and
    -- simply starts at 1. Never fail the seed run over this.
    NULL;
END $$;
