-- =============================================================================
-- 0193_privacy_erasure.sql
--
-- Resident erasure / de-identification under the NSW Privacy and Personal
-- Information Protection Act 1998 (PPIP Act), IPP 5 (s.12(c)): an agency must
-- not keep personal information for longer than is necessary for the purpose it
-- was collected for. Residents also simply ask to be removed, and today that
-- would mean hand-written SQL across forty tables plus the audit log — which in
-- practice means it does not happen, or it happens badly.
--
-- THE DESIGN THIS SCHEMA ENCODES: ERASE THE PERSON, KEEP THE TRANSACTION
--
-- A rates receipt must survive. It is a financial record with statutory
-- retention (State Records Act 1998; the council's retention authority), it is reconciled
-- into a general ledger that has been signed off, and it is the council's proof
-- that money was received. The NAME attached to it need not survive. Deleting
-- the customer row would break referential integrity across forty tables,
-- unbalance the ledger and destroy records the council is legally required to
-- keep; keeping everything makes the erasure meaningless. So this is
-- DE-IDENTIFICATION: the row stays, the person is taken out of it.
--
-- WHAT THIS MIGRATION ADDS
--
--   1. property.erasure_request  — the workflow record. Recorded, identity
--      verified, assessed against named rules, decided, executed, evidenced.
--      Its OWN identifying columns (who asked, how we checked them) are erased
--      when the erasure completes — a privacy workflow that permanently files
--      the resident's name and driver-licence number in a new table has moved
--      the problem, not solved it.
--
--   2. property.erasure_target   — the PLAN: one row per table+column+action,
--      written by the preview and re-written by the execution from the same
--      code. This is what makes the preview and the act impossible to drift
--      apart, and what the certificate is built from.
--
--   3. property.erasure_event    — a step-by-step account of who did what and
--      when. Separate from the request row because the request row is a current
--      state and evidence needs a sequence.
--
--   4. property.customer.erased_at / erasure_request_id — the tombstone marker,
--      so every screen, report and API can tell an erased record apart from a
--      merged or simply inactive one, and so a second erasure is a no-op rather
--      than a second pass over the same rows.
--
-- WHY THE WORKFLOW IS IN THE DATABASE AND NOT A STATUS FIELD ON THE CUSTOMER
-- A refused request is as important as an approved one — the Privacy
-- Commissioner's first question about a refusal is "on what ground, decided by
-- whom, and when". A request that never results in an erasure would leave no
-- trace at all if the only record were a flag on the customer.
--
-- Additive only. Nothing here changes an existing table's behaviour except the
-- two nullable columns on property.customer.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- The request
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS property.erasure_request_seq;

CREATE TABLE property.erasure_request (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Human reference. It is deliberately the ONLY thing that ties the erased
    -- customer row back to this request, and it carries no personal meaning, so
    -- it is safe to print on a certificate and safe to leave in a tombstone.
    request_number      text NOT NULL UNIQUE
                        DEFAULT ('ER-' || to_char(now(), 'YYYY') || '-'
                                 || lpad(nextval('property.erasure_request_seq')::text, 4, '0')),
    customer_id         uuid NOT NULL REFERENCES property.customer(id),
    -- A snapshot of the council's own reference for the person, taken when the
    -- request is raised. After erasure the customer row keeps its number too;
    -- this copy is what lets the certificate name the record without a join to
    -- a row that may since have been merged.
    customer_number     text,

    -- 'request'   — a resident (or their authorised representative) asked.
    -- 'retention' — nobody asked; the council no longer needs the information.
    --               Same machinery, different trigger. See RETENTION below.
    source              text NOT NULL DEFAULT 'request'
                        CHECK (source IN ('request', 'retention')),

    -- draft → verified → assessed → approved/refused → executing → completed
    --                                                            → failed
    -- 'withdrawn' is its own end state: a resident who changes their mind is not
    -- a refusal, and recording it as one would misstate the council's numbers.
    status              text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft','verified','assessed','approved','refused',
                                          'executing','completed','failed','withdrawn')),

    -- ---- Identity: erased on completion ----------------------------------
    -- Held only long enough to check that the person asking is the person on the
    -- record. Once the erasure has run, keeping them would re-create exactly the
    -- personal information the request was about.
    requester_name      text,
    requester_contact   text,
    requester_relation  text,          -- 'self' | 'representative' | 'executor' | ...
    identity_evidence   text,          -- what was sighted, in words. Never a document.
    grounds             text,          -- why they are asking, in their words

    verified_by         uuid REFERENCES platform.app_user(id),
    verified_at         timestamptz,
    verification_method text,

    -- ---- Assessment ------------------------------------------------------
    -- The named rules as they stood when the request was assessed, so a later
    -- change to the rules cannot rewrite the reason a decision was made.
    assessed_by         uuid REFERENCES platform.app_user(id),
    assessed_at         timestamptz,
    assessment_notes    text,
    findings            jsonb NOT NULL DEFAULT '[]'::jsonb,
    -- A blocking rule an officer has consciously set aside, with a reason. Only
    -- rules marked overridable in code can appear here; the statutory ones
    -- cannot be overridden at all.
    overrides           jsonb NOT NULL DEFAULT '[]'::jsonb,

    -- ---- Decision --------------------------------------------------------
    decision            text CHECK (decision IN ('approve','refuse')),
    decision_reason     text,
    decided_by          uuid REFERENCES platform.app_user(id),
    decided_at          timestamptz,

    -- ---- Execution -------------------------------------------------------
    -- decided_by <> executed_by is enforced in the service, not here: the
    -- constraint would fire on a partially-filled row and the message a person
    -- needs to read ("someone else has to press this") is not a constraint name.
    executed_by         uuid REFERENCES platform.app_user(id),
    executed_at         timestamptz,
    job_id              uuid,
    error               text,

    -- ---- Evidence --------------------------------------------------------
    -- The preview taken at the moment of the decision, and what execution
    -- actually did. The test that matters is that these two agree.
    preview             jsonb,
    result              jsonb,
    certificate_number  text UNIQUE,
    certificate_at      timestamptz,

    created_by          uuid REFERENCES platform.app_user(id),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_erasure_request_customer ON property.erasure_request (customer_id);
CREATE INDEX idx_erasure_request_status   ON property.erasure_request (status, created_at DESC);

-- Only ONE erasure can be in flight for a person at a time. Two officers each
-- running one would each compute a plan against a database the other is
-- changing underneath them, and the second would report a much smaller erasure
-- than it performed.
CREATE UNIQUE INDEX uq_erasure_request_live
    ON property.erasure_request (customer_id)
 WHERE status IN ('draft','verified','assessed','approved','executing');

-- ---------------------------------------------------------------------------
-- The plan (also the evidence)
-- ---------------------------------------------------------------------------
-- One row per table+column+action. Written by the PREVIEW, and re-written by
-- the EXECUTION from the same builder, so "what will happen" and "what did
-- happen" are the same shape and can be compared row for row.
CREATE TABLE property.erasure_target (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id    uuid NOT NULL REFERENCES property.erasure_request(id) ON DELETE CASCADE,
    -- 'preview' rows are the plan; 'result' rows are what execution did.
    phase         text NOT NULL CHECK (phase IN ('preview','result')),
    seq           integer NOT NULL,          -- plan order, so the account reads the same way twice
    entity        text NOT NULL,             -- 'property.service_request'
    label         text NOT NULL,             -- 'Service requests', in words a resident can read
    action        text NOT NULL,             -- clear | tombstone | token | redact | sweep | delete | keep
    columns       text[] NOT NULL DEFAULT '{}',
    rows_affected integer NOT NULL DEFAULT 0,
    reason        text,                      -- WHY this is erased, or why it is kept
    rule_code     text,                      -- the named rule that decided it, if any
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_erasure_target_request ON property.erasure_target (request_id, phase, seq);

-- ---------------------------------------------------------------------------
-- The account of who did what
-- ---------------------------------------------------------------------------
CREATE TABLE property.erasure_event (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id  uuid NOT NULL REFERENCES property.erasure_request(id) ON DELETE CASCADE,
    event       text NOT NULL,
    detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
    -- The STAFF member. Staff names are accountability, not the resident's
    -- personal information, and they are the whole point of an evidence trail —
    -- so they stay after the erasure. The display name is copied in because a
    -- certificate produced in five years must still read as a name.
    actor_id    uuid REFERENCES platform.app_user(id),
    actor_name  text,
    at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_erasure_event_request ON property.erasure_event (request_id, at);

-- ---------------------------------------------------------------------------
-- The tombstone marker on the customer
-- ---------------------------------------------------------------------------
-- An erased customer is NOT the same thing as an inactive one or a merged one,
-- and every screen that shows people needs to be able to tell. It also makes a
-- second erasure of the same person a cheap no-op instead of a second full pass.
ALTER TABLE property.customer
  ADD COLUMN erased_at          timestamptz,
  ADD COLUMN erasure_request_id uuid REFERENCES property.erasure_request(id),
  -- A legal hold: a court order, a subpoena, a GIPA access application, an
  -- Ombudsman or ICAC matter. It exists INDEPENDENTLY of any erasure request —
  -- it is recorded when the council is told about the matter, which is usually
  -- long before anybody asks to be erased — so it lives on the customer, not on
  -- the request. It is the one block that can never be overridden: destroying
  -- records that are the subject of a legal process is a separate offence, and
  -- no privacy right cures it.
  ADD COLUMN legal_hold_until   date,
  ADD COLUMN legal_hold_reason  text;
COMMENT ON COLUMN property.customer.erased_at IS
  'Set when this record was de-identified under the PPIP Act. The row survives so the transactions that reference it stay intact; the person has been removed from it.';

CREATE INDEX idx_customer_erased ON property.customer (erased_at) WHERE erased_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
-- The erasure workflow is itself audited, for the same reason the permission
-- tables are (0188): "who decided this person could be erased" is the question
-- that gets asked, and a decision with no history behind it is not evidence.
--
-- The REDACT list matters. erasure_request holds the requester's name, contact
-- and the identity evidence while the request is live; auditing those verbatim
-- would copy them into audit.audit_log, which is retained for years — so the
-- history records THAT they were set and later cleared (they stay in
-- changed_keys) without recording what they were. Without this, the erasure
-- workflow would be the one place in the system that reliably preserved the
-- name of every resident who ever asked to be forgotten.
--
-- `preview` and `result` are redacted for the same reason and one more:
-- they are large jsonb documents that already live on the row, so an audit
-- copy adds no accountability at all — only a second, harder-to-find copy
-- of whatever free text was in them.
DROP TRIGGER IF EXISTS trg_audit_erasure_request ON property.erasure_request;
CREATE TRIGGER trg_audit_erasure_request
  AFTER INSERT OR UPDATE OR DELETE ON property.erasure_request
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex(
    'id', 'requester_name,requester_contact,requester_relation,identity_evidence,grounds,preview,result');

-- Keep updated_at honest, the same way every other table in this schema does.
CREATE TRIGGER trg_erasure_request_ts BEFORE UPDATE ON property.erasure_request
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

-- ---------------------------------------------------------------------------
-- RETENTION
-- ---------------------------------------------------------------------------
-- "We no longer need this" is the path the Act actually requires, and it uses
-- exactly the same machinery: an erasure_request with source='retention'. What
-- a council still has to decide for itself is written on the staff screen and
-- in the service; it is not something software can choose, because it is a
-- disposal decision under the State Records Act and it needs a records manager,
-- not a default value.
COMMENT ON TABLE property.erasure_request IS
  'A request to erase (de-identify) a resident. source=request when a person asks; source=retention when the council no longer needs the information. The identifying columns on this row are themselves erased when the erasure completes.';
