-- =============================================================================
-- 0317  Which areas a permit type is issued for, and an audit trail under the
--       two things an officer can now delete.
--
-- Three changes, all from the same report after a council looked at the
-- screens.
--
-- ---------------------------------------------------------------------------
-- 1. A PERMIT TYPE BELONGS TO AREAS
-- ---------------------------------------------------------------------------
-- Every parking permit type applied EVERYWHERE. There was no way to say
-- otherwise, so a resident choosing a permit was shown every type the council
-- had ever configured, including the ones for a scheme on the other side of
-- the municipality. In the worked example that reads as two "Resident parking
-- permit" entries in a resident's dropdown, one of them with a suburb in its
-- name to tell them apart, which is a naming workaround for a missing rule.
--
-- The rule a real council has is simpler: a type is issued FOR a scheme, and a
-- scheme is a set of areas. A council with one scheme sets nothing and the type
-- applies everywhere, which is why no rows means no restriction rather than no
-- areas. A council running a CBD scheme and a separate beachside one lists the
-- areas of each, and a resident is only ever offered the permit their own
-- address could actually hold.
--
-- This is NOT the same as an area ENTITLEMENT (0312). An entitlement says the
-- rule is different in this area; this says the type is not issued there at
-- all. An exception street is the first; two schemes in one council is the
-- second.
--
-- ---------------------------------------------------------------------------
-- 2. THE TWO REGISTERS AN OFFICER CAN NOW DELETE FROM
-- ---------------------------------------------------------------------------
-- A parking permit and a registration check can both be deleted by an
-- authorised officer from this build. Neither was auditable, which is what
-- makes deletion from them safe to offer at all:
--
--   • A registration check is EVIDENCE. The whole argument for that register
--     is that it holds what an officer was shown at the moment they looked, so
--     a contested infringement is a record rather than an argument. A check
--     that can be deleted with nothing left behind is a register an infringement
--     cannot be defended from, and worse, it is one anybody could quietly tidy.
--     Under the audit trigger the row leaves the officer's register and the
--     deletion lands in audit.audit_log with the whole row in `old_data`, who
--     did it and when. The evidence survives the tidying.
--
--   • A parking permit is a DECISION AND MONEY. Deleting one that was never
--     issued is housekeeping; deleting one a resident paid for would remove the
--     council's record of taking their money. The service refuses the second
--     (parking-permit.service.ts) and the trigger records the first.
--
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. THE AREAS A PERMIT TYPE IS ISSUED FOR
-- ---------------------------------------------------------------------------
/* NO ROWS MEANS EVERY AREA, which is the one design decision in this table.
   The alternative is to require a council to list every area for every type,
   which is a migration that silently stops issuing permits the day somebody
   adds an area and forgets to add it to four types. "Unrestricted until
   somebody restricts it" fails in the direction that keeps a scheme running. */
CREATE TABLE IF NOT EXISTS property.parking_type_area (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_type_id uuid NOT NULL REFERENCES property.permit_type(id) ON DELETE CASCADE,
  area_id        uuid NOT NULL REFERENCES property.parking_area(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (permit_type_id, area_id)
);
CREATE INDEX IF NOT EXISTS idx_parking_type_area_type
  ON property.parking_type_area (permit_type_id);
CREATE INDEX IF NOT EXISTS idx_parking_type_area_area
  ON property.parking_type_area (area_id);

DROP TRIGGER IF EXISTS trg_parking_type_area_ts ON property.parking_type_area;
CREATE TRIGGER trg_parking_type_area_ts BEFORE INSERT OR UPDATE ON property.parking_type_area
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON TABLE property.parking_type_area IS
  'Which parking areas a permit type is issued for. NO ROWS MEANS EVERY AREA, deliberately: a council with one scheme configures nothing, and a council that adds an area later does not silently stop issuing permits in it. Distinct from parking_entitlement, which says the RULE is different in an area rather than that the type is not issued there.';

-- ---------------------------------------------------------------------------
-- 2. THE AUDIT TRAIL UNDER WHAT CAN NOW BE DELETED
-- ---------------------------------------------------------------------------
/* AFTER INSERT OR UPDATE OR DELETE, which is the point: the DELETE is the row
   that matters here and it carries the whole deleted record in old_data. */
DROP TRIGGER IF EXISTS trg_audit_parking_check ON property.parking_check;
CREATE TRIGGER trg_audit_parking_check
  AFTER INSERT OR UPDATE OR DELETE ON property.parking_check
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---- AND THE TRAP THAT ATTACHING IT FOUND ---------------------------
 * `audit.log_change()` read the record id out of a column called `id` and
 * nothing else. Every table it had ever been attached to had one, so the
 * assumption was invisible — until this one, whose key is `permit_id`,
 * because a parking permit IS a permit rather than having one.
 *
 * What happened was not a clear refusal. The trigger wrote a NULL record id
 * into audit.audit_log, the NOT NULL constraint there raised, and what the
 * resident saw was their parking application failing with "Something went
 * wrong". An audit trigger that breaks the thing it is auditing is the worst
 * possible failure for a safety feature, and the next person to attach this to
 * a table with a different key would have met exactly the same thing.
 *
 * So the function falls back to the table's PRIMARY KEY when there is no `id`,
 * read from the catalogue. The common path is untouched: a table with an `id`
 * never reaches the lookup. A table with neither an `id` nor a primary key now
 * says so in one sentence naming itself, rather than failing somewhere else. */
CREATE OR REPLACE FUNCTION audit.log_change()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
    v_user   uuid;
    v_old    jsonb;
    v_new    jsonb;
    v_row    jsonb;
    v_id     text;
    v_keys   text[];
    v_pk     text[];
BEGIN
    BEGIN
        v_user := nullif(current_setting('app.current_user_id', true), '')::uuid;
    EXCEPTION WHEN others THEN
        v_user := NULL;
    END;

    IF (TG_OP <> 'INSERT') THEN v_old := to_jsonb(OLD); END IF;
    IF (TG_OP <> 'DELETE') THEN v_new := to_jsonb(NEW); END IF;
    v_row := COALESCE(v_new, v_old);

    v_id := (v_row ->> 'id');
    IF v_id IS NULL THEN
        /* The primary key's columns, in order, joined with a colon where the
           key is composite. Looked up only on a table with no `id`, so the
           hot path pays nothing for it. */
        SELECT array_agg(a.attname ORDER BY k.ord) INTO v_pk
          FROM pg_index i
          JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
          JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         WHERE i.indrelid = TG_RELID AND i.indisprimary;
        IF v_pk IS NULL THEN
            RAISE EXCEPTION
              'audit.log_change is attached to %.% which has neither an id column nor a primary key, so a change to it cannot be identified. Use audit.log_change_ex(''<key columns>'') instead.',
              TG_TABLE_SCHEMA, TG_TABLE_NAME;
        END IF;
        SELECT string_agg(v_row ->> col, ':' ORDER BY ord) INTO v_id
          FROM unnest(v_pk) WITH ORDINALITY AS t(col, ord);
    END IF;

    IF (TG_OP = 'DELETE') THEN
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'delete', v_user, v_old, NULL);
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        SELECT array_agg(key) INTO v_keys
          FROM jsonb_each(v_new)
         WHERE v_new -> key IS DISTINCT FROM v_old -> key;
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'update', v_user, v_old, v_new, v_keys);
        RETURN NEW;
    ELSE
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'insert', v_user, v_new);
        RETURN NEW;
    END IF;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_audit_parking_permit ON property.parking_permit;
CREATE TRIGGER trg_audit_parking_permit
  AFTER INSERT OR UPDATE OR DELETE ON property.parking_permit
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* THE PERMIT ITSELF, not only its parking half. A parking permit is a row in
   property.permit with a row in property.parking_permit beside it, and the
   cascade deletes the second when the first goes: an audit trail that held only
   the parking half would record the number plate and lose the number, the
   status, the dates and the fee. */
DROP TRIGGER IF EXISTS trg_audit_permit ON property.permit;
CREATE TRIGGER trg_audit_permit
  AFTER INSERT OR UPDATE OR DELETE ON property.permit
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- ---------------------------------------------------------------------------
-- 3. WHY A CHECK WAS DELETED
-- ---------------------------------------------------------------------------
/* The audit trail says WHAT was deleted and by whom. It cannot say why, and
   "why" is the whole question when a register of evidence loses a row. So the
   reason is captured on the way out and written into the audit trail's own
   record of the deletion, by updating the row with the reason immediately
   before deleting it. One statement, inside the same transaction, so the audit
   log holds an UPDATE carrying the reason and then the DELETE carrying the
   whole row including it. */
ALTER TABLE property.parking_check
  ADD COLUMN IF NOT EXISTS removal_reason text;

COMMENT ON COLUMN property.parking_check.removal_reason IS
  'Why an officer removed this check from the register. Written immediately before the delete, inside the same transaction, so the audit trail holds the reason as well as the row. Always NULL on a check that is still in the register.';
