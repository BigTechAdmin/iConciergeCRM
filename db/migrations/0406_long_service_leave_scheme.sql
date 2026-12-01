/* =============================================================================
 * 0406 LONG SERVICE LEAVE, CALCULATED (WP08.11)
 *
 * Long service leave was a leave type with an opening balance. It is now
 * calculated from service under the scheme the council works to:
 *
 *   * the entitlement (weeks) after the qualifying service (years), then the
 *     same rate for every year after;
 *   * service counts from the employee's start date, plus service recognised
 *     from another council (local government service is portable in WA);
 *   * on termination after the pro rata period, the leave owed is paid out pro
 *     rata, except for a reason the scheme excludes (misconduct, say);
 *   * the leave liability for every employee, vested or not.
 *
 * The WA local government scheme is seeded as 13 weeks after 10 years of
 * continuous local government service, with pro rata payment on termination
 * after 7 years. The figures are for the council to confirm against the Local
 * Government (Long Service Leave) Regulations and its own agreements.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.lsl_scheme (
  id                   int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  name                 text NOT NULL DEFAULT 'WA local government',
  qualifying_years     numeric NOT NULL DEFAULT 10 CHECK (qualifying_years > 0),
  entitlement_weeks    numeric NOT NULL DEFAULT 13 CHECK (entitlement_weeks > 0),
  pro_rata_after_years numeric CHECK (pro_rata_after_years IS NULL OR pro_rata_after_years >= 0),
  excluded_reasons     text[] NOT NULL DEFAULT ARRAY['misconduct'],
  default_weekly_hours numeric NOT NULL DEFAULT 38,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO property.lsl_scheme (id, pro_rata_after_years) VALUES (1, 7) ON CONFLICT DO NOTHING;

ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS lsl_prior_service_years numeric NOT NULL DEFAULT 0;
ALTER TABLE property.employee ADD COLUMN IF NOT EXISTS lsl_prior_employer text;

DROP TRIGGER IF EXISTS trg_audit_lsl_scheme ON property.lsl_scheme;
CREATE TRIGGER trg_audit_lsl_scheme AFTER INSERT OR UPDATE OR DELETE ON property.lsl_scheme FOR EACH ROW EXECUTE FUNCTION audit.log_change();
