-- =============================================================================
-- 0326_audit_trail_sealed.sql. THE AUDIT TRAIL CAN BE PROVED, NOT JUST READ.
--
-- Requirements: BR-15 (append-only, hash-chained, exports logged), WP04.13
-- (system-wide audit enquiry with export), WP04.14 to WP04.16 (formatted AP,
-- purchasing and payroll audit reports), WF-G2 (audit trail export, exports
-- logged), WF-G4 (a read-only Auditor role).
--
-- ============================== WHAT WAS HERE =================================
--
-- audit.audit_log has recorded every change to 226 tables since migration 0005:
-- who, when, the row before and the row after. It was a good record and a weak
-- piece of evidence. Anybody who could write to the database could change a row
-- of it, delete one, or insert one dated last year, and nothing would show.
--
-- Two things in the product DO change it on purpose, and both are obligations:
--
--   * RETENTION. The maintenance sweep deletes audit rows older than the
--     council's retention period (seven years by default), because the log holds
--     a full copy of every version of every resident record.
--   * PRIVACY ERASURE. An erasure overwrites the personal values inside old and
--     new copies of a person's rows, because otherwise their name survives in the
--     history after it has gone from the record.
--
-- Throwing either away to make the log "append-only" would trade one legal duty
-- for another. So the design keeps both and makes each of them PROVABLE.
--
-- ============================== HOW IT WORKS ==================================
--
--  1. A FINGERPRINT OF THE CONTENT, TAKEN AT WRITE TIME. Every new row gets a
--     sha256 of its before/after copies, written by a trigger that the writer
--     cannot bypass. It is never recomputed.
--
--  2. A SEAL. A sealing pass (the maintenance tick, about once a minute, or the
--     "Seal now" button) takes the rows not yet sealed, in order, gives each the
--     next number in an unbroken sequence and a hash over the previous row's
--     hash, its own identity (table, record, action, user, time) and its content
--     fingerprint. Change any of those in any sealed row and every hash after it
--     stops matching. Rows are sealed AFTER they commit, which is why sealing is
--     a pass rather than part of the insert: two transactions committing in the
--     opposite order to the one they started in cannot tangle the chain.
--
--  3. NOTHING CHANGES A ROW EXCEPT THREE NAMED ACTS. A trigger refuses every
--     UPDATE and DELETE, and TRUNCATE, unless the statement is one of:
--       * sealing, which may only fill the seal columns, once;
--       * privacy redaction, which may only change the before/after copies, and
--         is stamped `redacted_at` so the verifier reports it as a redaction and
--         not as tampering (the original fingerprint is kept);
--       * retention, which may only delete a SEALED row and leaves the row's
--         sequence number and hash behind in audit.audit_purged, holding no
--         personal information, so the chain stays checkable end to end.
--     Each act is switched on for one transaction by a setting only the code
--     that does it sets. It is not a defence against a database superuser, and
--     the screen says so; it is the defence against everything short of that,
--     and the head of the chain is shown so a council can record it elsewhere.
--
--  4. THE VERIFIER walks the whole chain (live and purged rows), recomputes each
--     hash and each content fingerprint, and reports the first break, any gap in
--     the sequence, any content that changed without a redaction stamp, and how
--     many rows are still waiting to be sealed.
--
--  5. WHO LOOKED. Every export and every integrity check is written to
--     audit.audit_access with the officer, the filter and the row count.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE audit.audit_log
  ADD COLUMN IF NOT EXISTS payload_hash text,
  ADD COLUMN IF NOT EXISTS chain_seq    bigint,
  ADD COLUMN IF NOT EXISTS prev_hash    text,
  ADD COLUMN IF NOT EXISTS row_hash     text,
  ADD COLUMN IF NOT EXISTS sealed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS redacted_at  timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS ux_audit_chain_seq ON audit.audit_log (chain_seq) WHERE chain_seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_unsealed ON audit.audit_log (id) WHERE chain_seq IS NULL;
CREATE INDEX IF NOT EXISTS idx_audit_changed_by ON audit.audit_log (changed_by, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_table_at ON audit.audit_log (entity_table, changed_at DESC);

CREATE TABLE IF NOT EXISTS audit.audit_purged (
  chain_seq   bigint PRIMARY KEY,
  audit_id    bigint NOT NULL,
  prev_hash   text NOT NULL,
  row_hash    text NOT NULL,
  entity_table text NOT NULL,
  changed_at  timestamptz NOT NULL,
  purged_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit.audit_seal (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sealed_at     timestamptz NOT NULL DEFAULT now(),
  from_seq      bigint NOT NULL,
  to_seq        bigint NOT NULL,
  head_hash     text NOT NULL
);

CREATE TABLE IF NOT EXISTS audit.audit_access (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    uuid,
  kind       text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count  integer,
  CONSTRAINT audit_access_kind_chk CHECK (kind IN ('enquiry_export','report_export','integrity_check','seal'))
);
CREATE INDEX IF NOT EXISTS idx_audit_access_at ON audit.audit_access (at DESC);

-- ---------------------------------------------------------------------------
-- The two hashes, written once, here, so the sealer and the verifier cannot
-- disagree about what was hashed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.payload_hash(p_old jsonb, p_new jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(COALESCE(p_old::text, '') || '|' || COALESCE(p_new::text, ''), 'sha256'), 'hex')
$$;

CREATE OR REPLACE FUNCTION audit.row_hash(p_prev text, p_seq bigint, p_id bigint, p_schema text, p_table text,
  p_record text, p_action text, p_by uuid, p_at timestamptz, p_payload text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(digest(
    COALESCE(p_prev, 'GENESIS') || '|' || p_seq || '|' || p_id || '|' || p_schema || '|' || p_table || '|'
    || COALESCE(p_record, '') || '|' || p_action || '|' || COALESCE(p_by::text, '') || '|'
    || to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || COALESCE(p_payload, ''), 'sha256'), 'hex')
$$;

-- ---------------------------------------------------------------------------
-- The guard.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.guard_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- A row cannot arrive already sealed or already redacted; both are things that
  -- happen TO a row afterwards, by the named acts below.
  NEW.chain_seq := NULL; NEW.prev_hash := NULL; NEW.row_hash := NULL; NEW.sealed_at := NULL; NEW.redacted_at := NULL;
  NEW.payload_hash := audit.payload_hash(NEW.old_data, NEW.new_data);
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION audit.guard_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.audit_purge', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'The audit trail is append-only: a row of it cannot be deleted. Old rows are removed only by the retention sweep.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.chain_seq IS NULL THEN
      RAISE EXCEPTION 'An audit row is removed by retention only after it has been sealed, so the chain can still be checked.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    INSERT INTO audit.audit_purged (chain_seq, audit_id, prev_hash, row_hash, entity_table, changed_at)
    VALUES (OLD.chain_seq, OLD.id, OLD.prev_hash, OLD.row_hash, OLD.entity_table, OLD.changed_at)
    ON CONFLICT (chain_seq) DO NOTHING;
    RETURN OLD;
  END IF;

  -- UPDATE. The identity of the row and its content fingerprint never change.
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.entity_schema IS DISTINCT FROM OLD.entity_schema
     OR NEW.entity_table IS DISTINCT FROM OLD.entity_table OR NEW.record_id IS DISTINCT FROM OLD.record_id
     OR NEW.action IS DISTINCT FROM OLD.action OR NEW.changed_by IS DISTINCT FROM OLD.changed_by
     OR NEW.changed_at IS DISTINCT FROM OLD.changed_at OR NEW.txid IS DISTINCT FROM OLD.txid
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash THEN
    RAISE EXCEPTION 'The audit trail is append-only: who changed what, and when, cannot be altered.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF current_setting('app.audit_seal', true) = 'on' THEN
    IF OLD.chain_seq IS NOT NULL THEN
      RAISE EXCEPTION 'This audit row is already sealed.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.old_data IS DISTINCT FROM OLD.old_data OR NEW.new_data IS DISTINCT FROM OLD.new_data
       OR NEW.changed_keys IS DISTINCT FROM OLD.changed_keys OR NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
      RAISE EXCEPTION 'Sealing may only fill the seal.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF current_setting('app.audit_redaction', true) = 'on' THEN
    IF NEW.chain_seq IS DISTINCT FROM OLD.chain_seq OR NEW.prev_hash IS DISTINCT FROM OLD.prev_hash
       OR NEW.row_hash IS DISTINCT FROM OLD.row_hash OR NEW.sealed_at IS DISTINCT FROM OLD.sealed_at
       OR NEW.changed_keys IS DISTINCT FROM OLD.changed_keys THEN
      RAISE EXCEPTION 'A privacy redaction may only change the personal values inside an audit row.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.old_data IS DISTINCT FROM OLD.old_data OR NEW.new_data IS DISTINCT FROM OLD.new_data THEN
      NEW.redacted_at := now();
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'The audit trail is append-only: a row of it cannot be changed.' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE OR REPLACE FUNCTION audit.guard_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The audit trail is append-only: it cannot be truncated, and the record of rows removed under retention cannot be changed.' USING ERRCODE = 'insufficient_privilege';
END $$;

-- Fingerprint every row already here, then switch the guard on. Rows that exist
-- today are fingerprinted as they stand now; the delivery note says so.
UPDATE audit.audit_log SET payload_hash = audit.payload_hash(old_data, new_data) WHERE payload_hash IS NULL;

DROP TRIGGER IF EXISTS trg_audit_guard_insert ON audit.audit_log;
CREATE TRIGGER trg_audit_guard_insert BEFORE INSERT ON audit.audit_log FOR EACH ROW EXECUTE FUNCTION audit.guard_insert();
DROP TRIGGER IF EXISTS trg_audit_guard_change ON audit.audit_log;
CREATE TRIGGER trg_audit_guard_change BEFORE UPDATE OR DELETE ON audit.audit_log FOR EACH ROW EXECUTE FUNCTION audit.guard_change();
DROP TRIGGER IF EXISTS trg_audit_guard_truncate ON audit.audit_log;
CREATE TRIGGER trg_audit_guard_truncate BEFORE TRUNCATE ON audit.audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit.guard_truncate();
DROP TRIGGER IF EXISTS trg_audit_purged_guard ON audit.audit_purged;
CREATE TRIGGER trg_audit_purged_guard BEFORE UPDATE OR DELETE ON audit.audit_purged FOR EACH STATEMENT EXECUTE FUNCTION audit.guard_truncate();
DROP TRIGGER IF EXISTS trg_audit_purged_truncate ON audit.audit_purged;
CREATE TRIGGER trg_audit_purged_truncate BEFORE TRUNCATE ON audit.audit_purged FOR EACH STATEMENT EXECUTE FUNCTION audit.guard_truncate();

-- ---------------------------------------------------------------------------
-- Sealing. One at a time (advisory lock), in id order, from the current head.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.seal(p_limit integer DEFAULT 5000)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  v_seq  bigint;
  v_prev text;
  v_last text;
  v_from bigint;
  v_n    integer := 0;
  r      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('lgerp.audit.seal'));
  SELECT seq, h INTO v_seq, v_prev FROM (
    SELECT chain_seq AS seq, row_hash AS h FROM audit.audit_log WHERE chain_seq IS NOT NULL
    UNION ALL
    SELECT chain_seq, row_hash FROM audit.audit_purged
  ) x ORDER BY seq DESC LIMIT 1;
  v_seq := COALESCE(v_seq, 0);
  v_from := v_seq + 1;
  PERFORM set_config('app.audit_seal', 'on', true);
  FOR r IN SELECT * FROM audit.audit_log WHERE chain_seq IS NULL ORDER BY id LIMIT GREATEST(p_limit, 1) LOOP
    v_seq := v_seq + 1;
    v_last := v_prev;
    v_prev := audit.row_hash(v_last, v_seq, r.id, r.entity_schema, r.entity_table, r.record_id, r.action,
                             r.changed_by, r.changed_at, r.payload_hash);
    UPDATE audit.audit_log
       SET chain_seq = v_seq, prev_hash = COALESCE(v_last, 'GENESIS'), row_hash = v_prev, sealed_at = now()
     WHERE id = r.id;
    v_n := v_n + 1;
  END LOOP;
  PERFORM set_config('app.audit_seal', 'off', true);
  IF v_n > 0 THEN
    INSERT INTO audit.audit_seal (from_seq, to_seq, head_hash) VALUES (v_from, v_seq, v_prev);
  END IF;
  RETURN v_n;
END $$;

-- ---------------------------------------------------------------------------
-- Retention, as the one function allowed to delete. Seals first, so an old row
-- that has never been sealed (one inserted with a back-dated time, say) is
-- sealed and then removed rather than refused.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.purge(p_days integer, p_limit integer, p_exempt text[])
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE v_n integer;
BEGIN
  PERFORM audit.seal(100000);
  PERFORM set_config('app.audit_purge', 'on', true);
  DELETE FROM audit.audit_log
   WHERE id IN (SELECT id FROM audit.audit_log
                 WHERE changed_at < now() - make_interval(days => p_days)
                   AND chain_seq IS NOT NULL
                   AND entity_table <> ALL(COALESCE(p_exempt, '{}'::text[]))
                 ORDER BY id LIMIT p_limit);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM set_config('app.audit_purge', 'off', true);
  RETURN v_n;
END $$;

-- ---------------------------------------------------------------------------
-- The verifier.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION audit.verify()
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  r            record;
  v_expect_seq bigint := 1;
  v_prev       text := NULL;
  v_live       bigint := 0;
  v_purged     bigint := 0;
  v_redacted   bigint := 0;
  v_breaks     jsonb := '[]'::jsonb;
  v_altered    jsonb := '[]'::jsonb;
  v_nbreak     integer := 0;
  v_naltered   integer := 0;
  v_calc       text;
  v_first      bigint := NULL;
BEGIN
  FOR r IN
    SELECT 'live' AS src, a.chain_seq AS seq, a.id, a.entity_schema, a.entity_table, a.record_id, a.action, a.changed_by,
           a.changed_at, a.payload_hash, a.prev_hash, a.row_hash, a.old_data, a.new_data, a.redacted_at
      FROM audit.audit_log a WHERE a.chain_seq IS NOT NULL
    UNION ALL
    SELECT 'purged', p.chain_seq, p.audit_id, NULL, p.entity_table, NULL, NULL, NULL, p.changed_at, NULL, p.prev_hash, p.row_hash,
           NULL, NULL, NULL
      FROM audit.audit_purged p
    ORDER BY 2
  LOOP
    IF v_first IS NULL THEN v_first := r.seq; v_expect_seq := r.seq; END IF;
    IF r.seq <> v_expect_seq THEN
      v_nbreak := v_nbreak + 1;
      IF v_nbreak <= 20 THEN v_breaks := v_breaks || jsonb_build_object('seq', v_expect_seq, 'problem', 'missing: sequence numbers ' || v_expect_seq || ' to ' || (r.seq - 1) || ' are not in the trail'); END IF;
      v_prev := NULL;  -- carry on from the row we do have, so one gap is reported once
    END IF;
    IF r.src = 'live' THEN
      v_live := v_live + 1;
      v_calc := audit.row_hash(r.prev_hash, r.seq, r.id, r.entity_schema, r.entity_table, r.record_id, r.action, r.changed_by, r.changed_at, r.payload_hash);
      IF v_calc <> r.row_hash THEN
        v_nbreak := v_nbreak + 1;
        IF v_nbreak <= 20 THEN v_breaks := v_breaks || jsonb_build_object('seq', r.seq, 'auditId', r.id, 'table', r.entity_table, 'problem', 'altered: who, what or when on this row no longer matches its seal'); END IF;
      END IF;
      IF audit.payload_hash(r.old_data, r.new_data) <> r.payload_hash THEN
        IF r.redacted_at IS NOT NULL THEN v_redacted := v_redacted + 1;
        ELSE
          v_naltered := v_naltered + 1;
          IF v_naltered <= 20 THEN v_altered := v_altered || jsonb_build_object('seq', r.seq, 'auditId', r.id, 'table', r.entity_table, 'recordId', r.record_id); END IF;
        END IF;
      END IF;
    ELSE
      v_purged := v_purged + 1;
    END IF;
    IF v_prev IS NOT NULL AND r.prev_hash IS DISTINCT FROM v_prev THEN
      v_nbreak := v_nbreak + 1;
      IF v_nbreak <= 20 THEN v_breaks := v_breaks || jsonb_build_object('seq', r.seq, 'auditId', r.id, 'table', r.entity_table, 'problem', 'unlinked: this row does not follow the one before it'); END IF;
    END IF;
    v_prev := r.row_hash;
    v_expect_seq := r.seq + 1;
  END LOOP;
  RETURN jsonb_build_object(
    'ok', v_nbreak = 0 AND v_naltered = 0,
    'firstSeq', v_first,
    'lastSeq', CASE WHEN v_first IS NULL THEN NULL ELSE v_expect_seq - 1 END,
    'headHash', v_prev,
    'liveRows', v_live,
    'purgedRows', v_purged,
    'redactedRows', v_redacted,
    'unsealedRows', (SELECT count(*) FROM audit.audit_log WHERE chain_seq IS NULL),
    'chainBreaks', v_nbreak,
    'breaks', v_breaks,
    'contentAltered', v_naltered,
    'altered', v_altered,
    'checkedAt', now());
END $$;

-- ---------------------------------------------------------------------------
-- WF-G4: a read-only Auditor role. Every module's view permission and the audit
-- enquiry, and nothing that changes anything. Seeded, so a council can assign it
-- on the Users screen; it grants no confidential governance papers.
-- ---------------------------------------------------------------------------
INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES ('auditor', 'Auditor',
  'Read-only access across the system for an internal or external auditor: every register, the audit trail and its exports. Can change nothing.',
  ARRAY['audit.view','animals.view','appointments.view','assets.view','community.view','contracts.view','customers.view',
        'disposal.view','finance.view','governance.view','health.view','infringements.view','jobs.view','kb.view',
        'notifications.view','orders.view','parking.view','people.view','permits.view','planning.view','plant.view',
        'poolfire.view','procurement.view','property.view','rates.view','registers.view','requests.view','stores.view',
        'venue.view','waste.view','water.view','process.view','privacy.view'], true)
ON CONFLICT (code) DO NOTHING;

-- Administrators already hold '*'. Nobody else is granted audit.view by this
-- migration; a council grants it on the Users screen.

-- Seal what is here now, so the chain starts at upgrade rather than at the
-- first maintenance tick.
SELECT audit.seal(10000000);
