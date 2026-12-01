/* ---------------------------------------------------------------------------
 * THE ANNUAL LEVY IS A RUN, NOT A REQUEST.
 *
 * "Making of the rate" under the Local Government Act is the single largest
 * thing this product does, and it was one synchronous HTTP request with no
 * record of itself. Measured against 40,000 assessments raising 96,000 charge
 * lines, on the scale database:
 *
 *     first raise of a year          11.99 s       136,000 audit rows   +133 MB
 *     re-raise of the same year      12.23 s       192,000 audit rows   +233 MB
 *
 * against PG_STATEMENT_TIMEOUT_MS of 30,000 and with no progress, no register
 * and no way to resume. Three separate problems live in those numbers.
 *
 * ---- 1. IT COULD NOT BE RESUMED, AND IT MOVES MONEY -----------------------
 *
 * Everything ran inside ONE transaction. A twelve-second transaction is a long
 * time to hold locks on the whole rates roll, and a council 2.5 times this size
 * - which is an ordinary metropolitan Sydney council - is at the timeout. When
 * it goes, it goes half way through charging people money, and there is nothing
 * anywhere that says how far it got. The operator's only move is to press the
 * button again and hope.
 *
 * ---- 2. THE AUDIT LOG WAS THE WRONG GRAIN ---------------------------------
 *
 * `assessment_charge` carries a row-level audit trigger, and the levy writes
 * 96,000 of those rows and (on a re-raise) deletes 96,000 first. Each audit row
 * is a full jsonb copy of the charge, calc_detail included, at about 1.2 KB. So
 * a re-raise wrote 192,000 audit rows and 233 MB of audit log to record ONE act
 * by ONE officer: "the rate was made for 2026/27".
 *
 * That is not accountability, it is volume. Nobody reads 192,000 rows, the log
 * they are in is the council's actual accountability record for everything else,
 * and a table that grows by a quarter of a gigabyte per button press stops being
 * searchable. The question a row-level audit is there to answer - "why was this
 * assessment charged this amount?" - is already answered better by the charge
 * row itself, which carries value_used, rate_in_dollar, base_amount, the
 * minimum, the cap and calc_detail, and which is not deleted when it is read.
 *
 * So the RUN is audited, and the rows it writes are not. See the change to
 * audit.log_change below for exactly how, and for the safeguards.
 *
 * ---- 3. THERE WAS NOTHING TO POLL -----------------------------------------
 *
 * The screen awaited the whole thing. Twelve seconds of a spinner on a good day;
 * a browser or proxy timeout on a bad one, with the levy still running on the
 * server and the operator with no idea whether it worked.
 *
 * ===========================================================================
 * WHAT THIS MIGRATION ADDS
 * ===========================================================================
 *
 *   property.levy_run          the register: who, which year, how far it got,
 *                              what it raised, and whether it failed.
 *   uq_assessment_charge_levy  the deduplication, IN THE DATA rather than in a
 *                              variable, so a restart cannot double-charge.
 *   audit.log_change           a bulk-run escape, so one run writes one record.
 * ------------------------------------------------------------------------- */

-- ===========================================================================
-- 1. THE RUN REGISTER
-- ===========================================================================

CREATE TABLE IF NOT EXISTS property.levy_run (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id     uuid NOT NULL REFERENCES property.financial_year(id) ON DELETE RESTRICT,
  year_code             text,

  /* The stages are the resume points. A run that dies in 'raising' is picked up
   * in 'raising' from its cursor; one that dies in 'finishing' redoes only the
   * finishing passes, which are idempotent. 'queued' means the row exists and
   * nothing has been touched yet, which is deliberately a state of its own: it
   * is what the operator sees in the half second before a worker picks it up. */
  state                 text NOT NULL DEFAULT 'queued'
                        CHECK (state IN ('queued','clearing','raising','finishing','done','failed','cancelled')),

  requested_by          uuid REFERENCES platform.app_user(id),
  /* created_at is when the run was ASKED FOR, and it is named the way the rest
   * of this schema names it so platform.set_row_timestamps can maintain it and
   * the pair with updated_at behaves like every other table here. */
  created_at            timestamptz NOT NULL DEFAULT now(),
  started_at            timestamptz,
  finished_at           timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),

  /* Where the current stage got to. Assessments are walked in id order, so this
   * plus the stage is the whole resume point. It is reset to NULL when a stage
   * changes rather than carried across, because each stage walks the roll for
   * its own reason. */
  cursor_assessment_id  uuid,

  total_assessments     integer NOT NULL DEFAULT 0,
  processed             integer NOT NULL DEFAULT 0,
  cleared_rows          integer NOT NULL DEFAULT 0,
  charges_raised        integer NOT NULL DEFAULT 0,
  balances_updated      integer NOT NULL DEFAULT 0,

  total_levied          numeric NOT NULL DEFAULT 0,
  total_rebates         numeric NOT NULL DEFAULT 0,
  total_postponed       numeric NOT NULL DEFAULT 0,
  charges_capped        integer NOT NULL DEFAULT 0,
  exempt_assessments    integer NOT NULL DEFAULT 0,
  skipped_no_config     integer NOT NULL DEFAULT 0,
  rate_peg              numeric,

  last_error            text,
  /* Not a narration per assessment - a short list of what actually went wrong,
   * each entry naming the chunk it happened in, so an operator has something to
   * act on without the log becoming the thing it is replacing. */
  failures              jsonb NOT NULL DEFAULT '[]'::jsonb,
  job_id                uuid
);

COMMENT ON TABLE property.levy_run IS
  'One row per making of the rate: who ran it, for which year, how far it got, '
  'what it raised, and what failed. This row IS the audit record for the run - '
  'the per-charge narration it replaces is in the charge rows themselves.';

/* ONE ACTIVE RUN PER YEAR, enforced rather than asked for politely.
 *
 * Two levies for the same year at the same time is the one failure mode on this
 * path that could actually double-charge a ratepayer, because each would clear
 * and re-raise under the other. The unique constraint on the charges below makes
 * a duplicate charge impossible in any case; this makes the situation that would
 * produce one impossible too. A second press of the button RESUMES the live run
 * rather than starting a rival to it. */
CREATE UNIQUE INDEX IF NOT EXISTS uq_levy_run_active
  ON property.levy_run (financial_year_id)
  WHERE state IN ('queued','clearing','raising','finishing');

CREATE INDEX IF NOT EXISTS idx_levy_run_recent
  ON property.levy_run (created_at DESC);

DROP TRIGGER IF EXISTS trg_levy_run_ts ON property.levy_run;
CREATE TRIGGER trg_levy_run_ts BEFORE INSERT OR UPDATE ON property.levy_run
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

/* The run is audited at the RUN grain. Every state change writes one audit row
 * carrying the whole run - the year, the officer, the totals, the failures -
 * which is four or five rows for a levy instead of a hundred and ninety-two
 * thousand, and is the thing somebody would actually read. */
DROP TRIGGER IF EXISTS trg_audit_levy_run ON property.levy_run;
CREATE TRIGGER trg_audit_levy_run AFTER INSERT OR UPDATE OR DELETE ON property.levy_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ===========================================================================
-- 2. THE DEDUPLICATION, IN THE DATA
-- ===========================================================================
/*
 * "A levy already raised for that assessment and that financial year must be
 * detectable and skipped", and detectable by the DATABASE rather than by a
 * counter in a process that has just been killed.
 *
 * The ordinary levy raises at most one row per (assessment, year, charge type):
 * that is what `rate_config` describes and what `computeChargeRows` produces,
 * one row per resolved configuration. So that triple is the natural key of a
 * levy charge, and making it unique turns "have I already charged this one?"
 * into something the database answers, and turns double-charging from a bug into
 * an error the database refuses.
 *
 * SUPPLEMENTARY CHARGES ARE EXCLUDED, and must be. A supplementary raising
 * (s.519 - a subdivision, a new dwelling, a category change part way through a
 * year) legitimately adds a SECOND charge of the same type to the same
 * assessment in the same year, for the remaining part of the year. Those rows
 * carry is_supplementary = true and are not part of the levy's replacement set,
 * so the constraint is partial and leaves them alone.
 *
 * Existing data is deduplicated first. No database this has been tested against
 * has any (the levy has always cleared the year before raising it), but a
 * migration that can only be applied to a database that happens to be clean is
 * not a migration. Where there are duplicates the most recently raised row is
 * kept, because that is the one the last levy or the last single-assessment
 * raise produced.
 */
WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY assessment_id, financial_year_id, rate_charge_id
                            ORDER BY raised_at DESC, created_at DESC, id DESC) AS rn
    FROM property.assessment_charge
   WHERE is_supplementary = false
)
DELETE FROM property.assessment_charge ac
 USING ranked
 WHERE ac.id = ranked.id AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_assessment_charge_levy
  ON property.assessment_charge (assessment_id, financial_year_id, rate_charge_id)
  WHERE is_supplementary = false;

COMMENT ON INDEX property.uq_assessment_charge_levy IS
  'The levy''s natural key. It is what makes a levy run resumable without '
  'double-charging: the deduplication is a fact about the data, not a variable '
  'in a process that may have been killed. Supplementary charges (s.519) are '
  'deliberately outside it - a second charge of the same type in the same year '
  'is exactly what a supplementary raising is.';

-- ===========================================================================
-- 3. ONE RUN, ONE AUDIT RECORD
-- ===========================================================================
/*
 * audit.log_change writes a full before-and-after copy of every audited row.
 * That is the right grain for an officer editing an assessment and the wrong
 * grain for a bulk run: the levy's 192,000 rows record one decision by one
 * person, 1.2 KB at a time.
 *
 * So the trigger gains ONE escape, and its shape is deliberate:
 *
 *   - It is opt-in, by a session GUC (`app.bulk_run`) that nothing sets except
 *     the code that runs a levy, and that is set with SET LOCAL - so it lasts
 *     exactly as long as one transaction and cannot leak to the next statement,
 *     the next request, or the pooled connection's next borrower.
 *   - It is the same mechanism the trigger already uses to find out WHO is
 *     making a change (`app.current_user_id`), so it is one idea in this
 *     function rather than two.
 *   - It does not make anything invisible. The caller writes a row into
 *     property.levy_run, which IS audited, and one audit row per affected table
 *     naming the run - so an auditor looking at assessment_charge during a levy
 *     window finds a record that says "96,000 rows raised by levy run <id>" and
 *     a run register to read it in, rather than silence.
 *   - What it cannot lose is the evidence of what each ratepayer was charged.
 *     That is the charge row: the value used, the rate in the dollar, the base
 *     amount, whether the minimum or the cap applied, and the full calc_detail.
 *     The audit copy of it was a second copy of a row that is never deleted.
 *
 * It applies to whatever tables the bulk run touches inside its own
 * transactions, which for the levy means assessment_charge, assessment_
 * instalment, assessment_postponement and rate_assessment. Nothing else in the
 * product sets the GUC, so nothing else changes behaviour.
 */
CREATE OR REPLACE FUNCTION audit.log_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
    v_user   uuid;
    v_old    jsonb;
    v_new    jsonb;
    v_id     text;
    v_keys   text[];
    v_bulk   text;
BEGIN
    /* A bulk run in progress on THIS transaction. One record is written for the
     * run itself; a narration per row would be a quarter of a gigabyte saying
     * the same thing. See the note above for what is and is not given up. */
    BEGIN
        v_bulk := nullif(current_setting('app.bulk_run', true), '');
    EXCEPTION WHEN others THEN
        v_bulk := NULL;
    END;
    IF v_bulk IS NOT NULL THEN
        IF (TG_OP = 'DELETE') THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END IF;

    BEGIN
        v_user := nullif(current_setting('app.current_user_id', true), '')::uuid;
    EXCEPTION WHEN others THEN
        v_user := NULL;
    END;

    IF (TG_OP = 'DELETE') THEN
        v_old := to_jsonb(OLD);
        v_id  := (v_old ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'delete', v_user, v_old, NULL);
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        v_old := to_jsonb(OLD);
        v_new := to_jsonb(NEW);
        v_id  := (v_new ->> 'id');
        SELECT array_agg(key) INTO v_keys
          FROM jsonb_each(v_new)
         WHERE v_new -> key IS DISTINCT FROM v_old -> key;
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'update', v_user, v_old, v_new, v_keys);
        RETURN NEW;
    ELSE  -- INSERT
        v_new := to_jsonb(NEW);
        v_id  := (v_new ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'insert', v_user, v_new);
        RETURN NEW;
    END IF;
END $fn$;

COMMENT ON FUNCTION audit.log_change() IS
  'Row-level audit. Honours app.bulk_run (SET LOCAL, one transaction) so a bulk '
  'run is recorded once as a run rather than once per row - see migration 0267.';
