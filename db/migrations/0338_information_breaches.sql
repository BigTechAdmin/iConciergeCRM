-- =============================================================================
-- 0338  THE INFORMATION BREACH REGISTER
--
-- Requirements list v0.1, M03: WP18.08 (Privacy and Responsible Information
-- Sharing Act 2024 (WA) obligations). Also serves the NSW Mandatory
-- Notification of Data Breach scheme (Privacy and Personal Information
-- Protection Act 1998, Part 6A), which a NSW council has run since November
-- 2023, so one register answers both.
--
-- Both schemes ask the same things of a council, in nearly the same words:
--   * contain a suspected breach at once;
--   * assess it within 30 days of first suspecting it: is serious harm likely?
--   * if it is, notify the Information or Privacy Commissioner and the affected
--     individuals as soon as practicable, or record the exception relied on;
--   * keep a register of every actual or suspected breach, notified or not,
--     with what was done to mitigate it and to stop it happening again.
--
-- A row is opened the moment a breach is suspected, because the 30 days run
-- from the suspicion, not from the day somebody got round to writing it down.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.information_breach (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference                text NOT NULL UNIQUE,
  scheme                   text NOT NULL,
  title                    text NOT NULL,
  description              text,
  how_it_happened          text,
  occurred_at              timestamptz,
  suspected_at             timestamptz NOT NULL DEFAULT now(),
  reported_by              text,
  kinds_of_information     text[] NOT NULL DEFAULT '{}',
  individuals_affected     integer,
  contained_at             timestamptz,
  containment_steps        text,
  assessment_due           date NOT NULL,
  assessed_at              timestamptz,
  serious_harm_likely      boolean,
  assessment_report        text,
  commissioner_notified_at timestamptz,
  commissioner_reference   text,
  individuals_notified_at  timestamptz,
  notification_method      text,
  exception_relied_on      text,
  mitigation_steps         text,
  prevention_steps         text,
  estimated_cost           numeric(14,2),
  status                   text NOT NULL DEFAULT 'suspected',
  closed_at                timestamptz,
  created_by               uuid,
  updated_by               uuid,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT information_breach_scheme_chk CHECK (scheme IN ('wa_pris', 'nsw_mndb')),
  CONSTRAINT information_breach_status_chk CHECK (status IN ('suspected', 'notifiable', 'not_notifiable', 'closed')),
  CONSTRAINT information_breach_people_chk CHECK (individuals_affected IS NULL OR individuals_affected >= 0),
  /* A breach found likely to cause serious harm is closed only once both
     notifications are recorded, or the exception the council relied on is. */
  CONSTRAINT information_breach_close_chk CHECK (
    status <> 'closed' OR serious_harm_likely IS NOT NULL),
  CONSTRAINT information_breach_notified_chk CHECK (
    status <> 'closed' OR serious_harm_likely = false OR exception_relied_on IS NOT NULL
    OR (commissioner_notified_at IS NOT NULL AND individuals_notified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_information_breach_open ON property.information_breach (assessment_due) WHERE status IN ('suspected', 'notifiable');

DROP TRIGGER IF EXISTS trg_audit_information_breach ON property.information_breach;
CREATE TRIGGER trg_audit_information_breach AFTER INSERT OR UPDATE OR DELETE ON property.information_breach
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* The Privacy Officer records and assesses breaches as well as erasure
   requests. A role an administrator has already changed by hand keeps what
   they gave it plus this one permission; nothing is taken away. */
UPDATE platform.app_role SET permissions = array_append(permissions, 'privacy.breach')
 WHERE code = 'privacy_officer' AND NOT ('privacy.breach' = ANY (permissions));
