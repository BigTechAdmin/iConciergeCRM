/* =============================================================================
 * 0402 REPORT LAYOUTS A COUNCIL CHOOSES (WP10.08)
 *
 * A council's fleet register is not the same as the next council's: one wants
 * the hour meter and fuel per hour, another the driver, depreciation and the net
 * result of each machine. A layout is the columns a report shows, in order, and
 * what it is sorted by. An officer saves their own, and can share one with
 * everybody who can run the report. Generic by report key, so another report
 * can offer layouts the same way.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.report_layout (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_key  text NOT NULL,
  name        text NOT NULL,
  columns     jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort_by     text,
  owner_id    uuid REFERENCES platform.app_user(id) ON DELETE CASCADE,
  is_shared   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_report_layout_key ON property.report_layout (report_key, owner_id);
DROP TRIGGER IF EXISTS trg_audit_report_layout ON property.report_layout;
CREATE TRIGGER trg_audit_report_layout AFTER INSERT OR UPDATE OR DELETE ON property.report_layout FOR EACH ROW EXECUTE FUNCTION audit.log_change();
