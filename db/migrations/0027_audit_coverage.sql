-- =============================================================================
-- 0027_audit_coverage.sql
-- Extend the audit log to the property sub-collections that weren't captured
-- before: improvements, valuations, ownership roles and documents. Now every
-- add/edit/remove of a building, valuation, owner link or attached document is
-- recorded in audit.audit_log (and shows on the property Audit tab).
--
-- Attachments get a dedicated trigger that strips the (potentially large) file
-- content out of the audit snapshot — we record who changed which document, not
-- a second copy of the file.
-- =============================================================================

DROP TRIGGER IF EXISTS trg_audit_improvement ON property.improvement;
DROP TRIGGER IF EXISTS trg_audit_valuation   ON property.valuation;
DROP TRIGGER IF EXISTS trg_audit_role        ON property.property_role;
CREATE TRIGGER trg_audit_improvement AFTER INSERT OR UPDATE OR DELETE ON property.improvement   FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_valuation   AFTER INSERT OR UPDATE OR DELETE ON property.valuation     FOR EACH ROW EXECUTE FUNCTION audit.log_change();
CREATE TRIGGER trg_audit_role        AFTER INSERT OR UPDATE OR DELETE ON property.property_role FOR EACH ROW EXECUTE FUNCTION audit.log_change();

-- Attachment: audit metadata only (no file bytes).
CREATE OR REPLACE FUNCTION audit.log_attachment_change()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_user uuid; v_old jsonb; v_new jsonb; v_id text; v_keys text[];
BEGIN
    BEGIN v_user := nullif(current_setting('app.current_user_id', true), '')::uuid;
    EXCEPTION WHEN others THEN v_user := NULL; END;

    IF (TG_OP = 'DELETE') THEN
        v_old := to_jsonb(OLD) - 'content'; v_id := (v_old ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'delete', v_user, v_old);
        RETURN OLD;
    ELSIF (TG_OP = 'UPDATE') THEN
        v_old := to_jsonb(OLD) - 'content'; v_new := to_jsonb(NEW) - 'content'; v_id := (v_new ->> 'id');
        SELECT array_agg(key) INTO v_keys FROM jsonb_each(v_new) WHERE v_new -> key IS DISTINCT FROM v_old -> key;
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'update', v_user, v_old, v_new, v_keys);
        RETURN NEW;
    ELSE
        v_new := to_jsonb(NEW) - 'content'; v_id := (v_new ->> 'id');
        INSERT INTO audit.audit_log(entity_schema, entity_table, record_id, action, changed_by, new_data)
        VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_id, 'insert', v_user, v_new);
        RETURN NEW;
    END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_attachment ON property.attachment;
CREATE TRIGGER trg_audit_attachment AFTER INSERT OR UPDATE OR DELETE ON property.attachment FOR EACH ROW EXECUTE FUNCTION audit.log_attachment_change();
