-- =============================================================================
-- 0005_audit.sql
-- Generic row-level audit history. Every insert/update/delete on an audited
-- table is written to audit.audit_log, including changes to the field
-- configuration itself (meta.field_definition) so config is fully traceable.
--
-- The acting user is read from the session GUC 'app.current_user_id', which the
-- API sets per request/transaction. Falls back to NULL for system operations.
-- =============================================================================

CREATE TABLE audit.audit_log (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_schema text NOT NULL,
    entity_table  text NOT NULL,
    record_id     text NOT NULL,                 -- text so it works for uuid or composite keys
    action        text NOT NULL CHECK (action IN ('insert','update','delete')),
    changed_by    uuid,
    changed_at    timestamptz NOT NULL DEFAULT now(),
    txid          bigint NOT NULL DEFAULT txid_current(),
    old_data      jsonb,
    new_data      jsonb,
    changed_keys  text[]                          -- which columns actually changed (for updates)
);
CREATE INDEX idx_audit_record ON audit.audit_log (entity_schema, entity_table, record_id, changed_at DESC);
CREATE INDEX idx_audit_changed_at ON audit.audit_log (changed_at DESC);

CREATE OR REPLACE FUNCTION audit.log_change()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_user   uuid;
    v_old    jsonb;
    v_new    jsonb;
    v_id     text;
    v_keys   text[];
BEGIN
    BEGIN
        v_user := nullif(current_setting('app.current_user_id', true), '')::uuid;
    EXCEPTION WHEN others THEN
        v_user := NULL;
    END;

    IF (TG_OP = 'DELETE') THEN
        v_old := to_jsonb(OLD);
        v_id  := (v_old ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'delete', v_user, v_old, NULL);
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        v_old := to_jsonb(OLD);
        v_new := to_jsonb(NEW);
        v_id  := (v_new ->> 'id');
        SELECT array_agg(key) INTO v_keys
          FROM jsonb_each(v_new)
         WHERE v_new -> key IS DISTINCT FROM v_old -> key;
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'update', v_user, v_old, v_new, v_keys);
        RETURN NEW;
    ELSE  -- INSERT
        v_new := to_jsonb(NEW);
        v_id  := (v_new ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'insert', v_user, v_new);
        RETURN NEW;
    END IF;
END;
$$;

-- Attach audit to core + configuration tables.
CREATE TRIGGER trg_audit_parcel   AFTER INSERT OR UPDATE OR DELETE ON property.parcel        FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_property AFTER INSERT OR UPDATE OR DELETE ON property.property      FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_field    AFTER INSERT OR UPDATE OR DELETE ON meta.field_definition FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_attr     AFTER INSERT OR UPDATE OR DELETE ON property.property_attribute FOR EACH ROW EXECUTE FUNCTION audit.log_change();
