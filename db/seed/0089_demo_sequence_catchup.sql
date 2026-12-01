-- =============================================================================
-- 0089_demo_sequence_catchup.sql
--
-- Push every meta.sequence_generator counter past the numbers the DEMO DATA has
-- just inserted.
--
-- WHY THIS IS A SEED AND NOT PART OF A MIGRATION
-- Migrations run BEFORE seeds. A migration that advanced these counters would be
-- looking at empty registers, so it would leave every one of them at 1, and then
-- the demo seeds would insert DR100001…DR100004, CR100001…CR100004,
-- AST100001…AST100900 and a demo org chart of P0001…P0500 / E0001…E0600. The
-- counters would still say 1.
--
-- WHAT THAT ACTUALLY BREAKS, which is why this file exists at all
-- The readiness checklist (GET /api/migration/readiness) added a check for
-- exactly this: "any sequence at or below the max value already in its table".
-- Run against a freshly installed demo database it reported five FAILURES —
-- sundry debtors, creditors, assets, positions and employees — and every one of
-- them was real. The very first sundry debtor a council created on a demo
-- install would be handed DR100001, which already exists, and the insert would
-- fail on the unique index. Nothing about that failure would tell anybody it was
-- a numbering problem.
--
-- The rate-roll registers (property, customer, assessment, parcel) were already
-- correct — migration 0035 and the loaders push them along — and GREATEST()
-- means running this over them anyway can only move a counter FORWARD, never
-- back. Rewinding a counter is how two records come to share one number, so
-- nothing here ever does.
--
-- The org chart's two counters are raw Postgres sequences rather than rows in
-- meta.sequence_generator (see migration 0179), and seed 0076 already advances
-- them — but only over `^P[0-9]+$` / `^E[0-9]+$`, so anything a council
-- imported with a different shape was not counted. The block at the bottom
-- catches those on the number rather than on the prefix.
-- =============================================================================

DO $$
DECLARE
    r        record;
    v_max    bigint;
BEGIN
    FOR r IN
        SELECT * FROM (VALUES
            ('PROPERTY_NUMBER',        'property.property',       'property_number'),
            ('CUSTOMER_NUMBER',        'property.customer',       'customer_number'),
            ('RATE_ASSESSMENT_NUMBER', 'property.rate_assessment','assessment_number'),
            ('AR_DEBTOR_NUMBER',       'property.ar_debtor',      'debtor_number'),
            ('AP_CREDITOR_NUMBER',     'property.ap_creditor',    'creditor_number'),
            ('ASSET_NUMBER',           'property.asset',          'asset_number'),
            ('PARCEL_NUMBER',          'property.parcel',         'parcel_number')
        ) AS t(seq, tbl, col)
    LOOP
        BEGIN
            -- Compare on the NUMBER, not the text: 'DR1000' sorts below
            -- 'DR0500' as text and above it as a number, and it is the number
            -- the counter issues.
            EXECUTE format(
                'SELECT COALESCE(max(regexp_replace(%I, ''\D'', '''', ''g'')::bigint), 0) FROM %s WHERE %I ~ ''^\D*\d+\D*$''',
                r.col, r.tbl, r.col) INTO v_max;
            IF v_max > 0 THEN
                -- The explicit ::citext matters. advance_sequence_past is
                -- declared (citext, text); called with a text record field
                -- PostgreSQL finds no candidate and raises undefined_function,
                -- which the handler below would have swallowed in silence —
                -- leaving every counter exactly where it was and this file
                -- reporting success. That is the same shape of failure this
                -- whole area exists to stop, so the handler now says so.
                PERFORM meta.advance_sequence_past(r.seq::citext, v_max::text);
            END IF;
        EXCEPTION WHEN undefined_table OR undefined_column THEN
            -- A database that predates one of these registers. Never fail a
            -- seed run over a counter for a table that is not there.
            RAISE NOTICE 'Sequence catch-up skipped %: % is not on this database', r.seq, r.tbl;
        END;
    END LOOP;

    -- The org chart's two raw sequences, matched on the number rather than on a
    -- prefix, so an imported P-CORP-0042 counts as 42 and is cleared.
    BEGIN
        SELECT COALESCE(max(regexp_replace(position_number, '\D', '', 'g')::bigint), 0) INTO v_max
          FROM property."position" WHERE position_number ~ '^\D*\d+\D*$';
        PERFORM setval('meta.seq_position_number', GREATEST((SELECT last_value FROM meta.seq_position_number), v_max, 1));

        SELECT COALESCE(max(regexp_replace(employee_number, '\D', '', 'g')::bigint), 0) INTO v_max
          FROM property.employee WHERE employee_number ~ '^\D*\d+\D*$';
        PERFORM setval('meta.seq_employee_number', GREATEST((SELECT last_value FROM meta.seq_employee_number), v_max, 1));
    EXCEPTION WHEN undefined_table OR undefined_column OR undefined_object THEN
        NULL;
    END;
END $$;
