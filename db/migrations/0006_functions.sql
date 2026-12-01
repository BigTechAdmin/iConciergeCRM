-- =============================================================================
-- 0006_functions.sql
-- Derived-value helpers. Keeps formatted_title consistent with the configurable
-- title_type template and its component values, with no app-side duplication.
-- =============================================================================

-- Build a formatted legal title from a title_type.format_template by replacing
-- {code} tokens with the matching value from the parcel's title_fields jsonb.
-- Unresolved tokens collapse to empty and whitespace is tidied.
CREATE OR REPLACE FUNCTION property.format_title(p_title_type_id uuid, p_fields jsonb)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_template text;
    v_out      text;
    v_kv       record;
BEGIN
    IF p_title_type_id IS NULL THEN RETURN NULL; END IF;
    SELECT format_template INTO v_template FROM property.title_type WHERE id = p_title_type_id;
    IF v_template IS NULL THEN RETURN NULL; END IF;

    v_out := v_template;
    FOR v_kv IN SELECT key, value FROM jsonb_each_text(coalesce(p_fields, '{}'::jsonb)) LOOP
        v_out := replace(v_out, '{' || v_kv.key || '}', coalesce(v_kv.value, ''));
    END LOOP;
    -- strip any tokens that had no supplied value
    v_out := regexp_replace(v_out, '\{[a-zA-Z0-9_]+\}', '', 'g');
    -- collapse repeated whitespace and trim
    v_out := btrim(regexp_replace(v_out, '\s+', ' ', 'g'));
    RETURN nullif(v_out, '');
END;
$$;

CREATE OR REPLACE FUNCTION property.maintain_parcel_title()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.formatted_title := property.format_title(NEW.title_type_id, NEW.title_fields);
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_parcel_format_title
    BEFORE INSERT OR UPDATE OF title_type_id, title_fields ON property.parcel
    FOR EACH ROW EXECUTE FUNCTION property.maintain_parcel_title();
