-- =============================================================================
-- 0370  LOCAL GOVERNMENT ELECTIONS: THE OWNERS AND OCCUPIERS ROLL, ELIGIBILITY
--       CLAIMS AND CANDIDATE NOMINATIONS
--
-- Requirements list v0.1, Release 2, M06 WP01.31: owners and occupiers roll
-- production, elector eligibility claims, candidate nominations, and the
-- hand-over to the Western Australian Electoral Commission.
--
-- AN ELECTION has its election day, the day the roll closes, the nomination
-- period, and its wards with the number of vacancies in each.
--
-- AN ELIGIBILITY CLAIM is a person who is not enrolled for the district as a
-- resident claiming to be on the owners and occupiers roll as an owner or an
-- occupier of rateable property, or as a body corporate's nominee. It is
-- received, then accepted or rejected with a reason, and ceases when the basis
-- for it ends. The claimant's details are personal information and are erased
-- with the person.
--
-- THE ROLL for an election is produced as at the day the roll closes: every
-- accepted claim not ceased, on a property that is rateable on that day, with
-- an owner's claim still matched by the ownership record where the claimant is
-- linked to a customer, an occupier's lease not ended, and no more than two
-- nominees for any body corporate on one property. It is handed to the
-- Electoral Commission as a file; nothing is sent from LGERP.
--
-- A NOMINATION is a candidate for a ward, received in the nomination period,
-- with the deposit and the checks recorded; accepted, rejected or withdrawn.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.election (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  election_day       date NOT NULL,
  roll_close_date    date NOT NULL,
  nominations_open   timestamptz NOT NULL,
  nominations_close  timestamptz NOT NULL,
  deposit_amount     numeric(10,2) NOT NULL DEFAULT 0,
  status             text NOT NULL DEFAULT 'planned',
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT election_status_chk CHECK (status IN ('planned', 'held', 'cancelled')),
  CONSTRAINT election_dates_chk CHECK (roll_close_date < election_day AND nominations_open < nominations_close AND nominations_close::date <= election_day)
);

CREATE TABLE IF NOT EXISTS property.election_ward (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id  uuid NOT NULL REFERENCES property.election(id) ON DELETE CASCADE,
  name         text NOT NULL,
  vacancies    int NOT NULL DEFAULT 1,
  CONSTRAINT election_ward_vacancies_chk CHECK (vacancies >= 1),
  CONSTRAINT uq_election_ward UNIQUE (election_id, name)
);

CREATE TABLE IF NOT EXISTS property.elector_claim (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_number         text NOT NULL UNIQUE,
  property_id          uuid NOT NULL REFERENCES property.property(id),
  customer_id          uuid REFERENCES property.customer(id) ON DELETE SET NULL,
  basis                text NOT NULL,
  claimant_name        text,
  residential_address  text,
  postal_address       text,
  body_corporate_name  text,
  lease_ends           date,
  received_on          date NOT NULL DEFAULT current_date,
  status               text NOT NULL DEFAULT 'received',
  decision_reason      text,
  decided_by           uuid,
  decided_at           timestamptz,
  ceased_on            date,
  ceased_reason        text,
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT elector_claim_basis_chk CHECK (basis IN ('owner', 'occupier', 'body_corporate_nominee')),
  CONSTRAINT elector_claim_status_chk CHECK (status IN ('received', 'accepted', 'rejected', 'ceased')),
  CONSTRAINT elector_claim_bc_chk CHECK (basis <> 'body_corporate_nominee' OR btrim(COALESCE(body_corporate_name, '')) <> '')
);
CREATE INDEX IF NOT EXISTS idx_elector_claim_property ON property.elector_claim (property_id);

CREATE TABLE IF NOT EXISTS property.candidate_nomination (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id           uuid NOT NULL REFERENCES property.election(id) ON DELETE CASCADE,
  ward_id               uuid NOT NULL REFERENCES property.election_ward(id) ON DELETE CASCADE,
  candidate_name        text NOT NULL,
  received_at           timestamptz NOT NULL DEFAULT now(),
  deposit_paid          numeric(10,2) NOT NULL DEFAULT 0,
  deposit_receipt       text,
  eligibility_confirmed boolean NOT NULL DEFAULT false,
  eligibility_note      text,
  status                text NOT NULL DEFAULT 'received',
  decision_reason       text,
  decided_by            uuid,
  decided_at            timestamptz,
  created_by            uuid,
  CONSTRAINT nomination_status_chk CHECK (status IN ('received', 'accepted', 'rejected', 'withdrawn'))
);

INSERT INTO meta.sequence_generator (code, name, prefix, min_digits, next_value, reset_scope)
VALUES ('ELECTOR_CLAIM', 'Elector eligibility claim', 'EC-', 5, 1, NULL)
ON CONFLICT (code) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_election ON property.election;
CREATE TRIGGER trg_audit_election AFTER INSERT OR UPDATE OR DELETE ON property.election FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_elector_claim ON property.elector_claim;
CREATE TRIGGER trg_audit_elector_claim AFTER INSERT OR UPDATE OR DELETE ON property.elector_claim FOR EACH ROW EXECUTE FUNCTION audit.log_change();
DROP TRIGGER IF EXISTS trg_audit_candidate_nomination ON property.candidate_nomination;
CREATE TRIGGER trg_audit_candidate_nomination AFTER INSERT OR UPDATE OR DELETE ON property.candidate_nomination FOR EACH ROW EXECUTE FUNCTION audit.log_change();
