/* =============================================================================
 * 0411 THE LONG TERM FINANCIAL PLAN FED FROM THE REGISTERS
 * (WP15.18, WP15.19, WP15.20, WP15.21)
 *
 * The asset register, the works program, the borrowings register, the lease
 * register and the grants register already know most of what the plan's later
 * years hold: depreciation, capital works, loan interest, lease income and
 * grant income. They are offered to the plan year by year, and can be put into
 * a scenario as figures for those accounts and years.
 *
 * A FIGURE TYPED BY AN OFFICER WINS. A register figure is replaced the next time
 * the registers are applied; a manual one is never overwritten by them.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.ltfp_override (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scenario_id  uuid NOT NULL REFERENCES property.ltfp_scenario(id) ON DELETE CASCADE,
  account_id   uuid NOT NULL REFERENCES property.gl_account(id) ON DELETE CASCADE,
  year_no      int NOT NULL CHECK (year_no BETWEEN 1 AND 10),
  amount       numeric NOT NULL,
  source       text NOT NULL CHECK (source IN ('manual','asset_register','works_program','borrowings','leases','grants')),
  note         text,
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scenario_id, account_id, year_no)
);
DROP TRIGGER IF EXISTS trg_audit_ltfp_override ON property.ltfp_override;
CREATE TRIGGER trg_audit_ltfp_override AFTER INSERT OR UPDATE OR DELETE ON property.ltfp_override FOR EACH ROW EXECUTE FUNCTION audit.log_change();
