/* =============================================================================
 * 0451 VICTORIA: PRIVACY INCIDENTS AND COLLECTION NOTICES (CRM-12)
 *
 *   information_breach.scheme gains vic_ovic: a Victorian council's privacy
 *   incident, recorded with the same clock and the same closing rule as the
 *   NSW and WA schemes, and notified to the Office of the Victorian
 *   Information Commissioner on its incident notification form.
 *
 *   privacy_notice: the collection notice a resident reads where the app or
 *   portal collects something about them (registering, reporting a problem,
 *   making a complaint). One per place. With none written, the notice for the
 *   council's own state is used, naming that state's privacy law.
 * ===========================================================================*/
ALTER TABLE property.information_breach DROP CONSTRAINT IF EXISTS information_breach_scheme_chk;
ALTER TABLE property.information_breach ADD CONSTRAINT information_breach_scheme_chk CHECK (scheme IN ('wa_pris', 'nsw_mndb', 'vic_ovic'));

CREATE TABLE IF NOT EXISTS property.privacy_notice (
  context     text PRIMARY KEY CHECK (context IN ('registration','request','complaint')),
  body        text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);
DROP TRIGGER IF EXISTS trg_audit_privacy_notice ON property.privacy_notice;
CREATE TRIGGER trg_audit_privacy_notice AFTER INSERT OR UPDATE OR DELETE ON property.privacy_notice
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('context', '');
