-- =============================================================================
-- 0069_property_config.sql  —  structured attributes + user-extensible parcel
-- status types.
--
--  * Attribute types can carry up to 4 coded/text/date sub-fields + an amount
--    (e.g. a "Zoning" attribute holding Instrument / Zone / Gazettal date; a
--    "Contributions" attribute holding a plan + a dollar amount). The captured
--    values flow into the s10.7 planning-certificate notations.
--  * Councils can define their own parcel status TYPES (beyond the fixed system
--    status active/inactive/proposed/historical) with a sort order and
--    plot-on-map / don't-use-QAS behaviour flags.
-- =============================================================================

-- --- Structured attribute config + capture -----------------------------------
CREATE TABLE IF NOT EXISTS property.property_attribute_type_config (
  attribute_value_id uuid PRIMARY KEY REFERENCES meta.lookup_value(id) ON DELETE CASCADE,
  has_amount         boolean NOT NULL DEFAULT false,
  amount_label       text,
  fields             jsonb NOT NULL DEFAULT '[]',   -- [{code,label,kind:text|coded|date|number,lookupSetCode}]
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- (in case an earlier build created the table without created_at)
ALTER TABLE property.property_attribute_type_config
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE property.property_attribute
  ADD COLUMN IF NOT EXISTS amount numeric,
  ADD COLUMN IF NOT EXISTS subfield_values jsonb;
-- (demo Zoning / Contributions attribute types + their sub-field config are
--  seeded in db/seed/0030_property_config.sql, after PROPERTY_ATTRIBUTE exists.)

-- --- User-extensible parcel status types -------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('PARCEL_STATUS_TYPE', 'Parcel Status Type', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order, attributes)
SELECT ls.id, v.code, v.label, v.ord, v.attrs::jsonb FROM meta.lookup_set ls JOIN (VALUES
  ('REGISTERED','Registered',10,'{"plotOnMap":true,"dontUseQas":false}'),
  ('PROPOSED','Proposed',20,'{"plotOnMap":true,"dontUseQas":true}'),
  ('HISTORICAL','Historical',30,'{"plotOnMap":false,"dontUseQas":true}'),
  ('UNREAL','Unreal / Notional',40,'{"plotOnMap":false,"dontUseQas":true}'),
  ('OPERATIONAL','Operational Land',50,'{"plotOnMap":true,"dontUseQas":false}'),
  ('COMMUNITY','Community Land',60,'{"plotOnMap":true,"dontUseQas":false}')
) AS v(code,label,ord,attrs) ON true WHERE ls.code='PARCEL_STATUS_TYPE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;

ALTER TABLE property.parcel
  ADD COLUMN IF NOT EXISTS status_type_id uuid REFERENCES meta.lookup_value(id);

-- Timestamp trigger on the new config table.
DROP TRIGGER IF EXISTS trg_property_attribute_type_config_ts ON property.property_attribute_type_config;
CREATE TRIGGER trg_property_attribute_type_config_ts BEFORE INSERT OR UPDATE ON property.property_attribute_type_config
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();
