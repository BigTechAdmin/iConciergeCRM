/* =============================================================================
 * 0414 DATED PAY RATES (WF-B1)
 *
 * The grade and step rates were one table with no date, so a new award's rates
 * could only be typed over the old ones on the day, and a pay run for a period
 * before that day would then pay the new rates. A new schedule of rates is now
 * loaded ahead of time with the date it applies from (as a percentage increase
 * on the rates in force, or as the figures themselves), approved by a second
 * officer, and the pay engine pays each period at the rates in force at its
 * end. property.pay_rate stays the rates in force today and is brought up to
 * date when a schedule's date arrives, so every other screen reading it is
 * unchanged.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.pay_rate_schedule (
  effective_from date PRIMARY KEY,
  title          text,
  basis          text NOT NULL DEFAULT 'figures' CHECK (basis IN ('percent','figures')),
  percent        numeric(7,4),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','applied')),
  created_by     uuid,
  approved_by    uuid,
  approved_at    timestamptz,
  applied_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS property.pay_rate_dated (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from date NOT NULL REFERENCES property.pay_rate_schedule(effective_from) ON DELETE CASCADE,
  award          text NOT NULL DEFAULT 'Local Government (State) Award',
  grade          text NOT NULL,
  step           integer NOT NULL,
  hourly_rate    numeric NOT NULL CHECK (hourly_rate > 0),
  UNIQUE (effective_from, award, grade, step)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['pay_rate_schedule','pay_rate_dated'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
