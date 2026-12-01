-- =============================================================================
-- 0030_property_config.sql  —  demo structured-attribute types.
--
-- Runs after PROPERTY_ATTRIBUTE is seeded. Adds two attribute types that carry
-- sub-fields, to demonstrate the structured-attribute + amount capability:
--   * Zoning — Instrument (LEP/DCP), Zone, Gazettal date
--   * Contributions (s7.11) — Contributions Plan + a dollar amount
-- Idempotent.
-- =============================================================================

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('ZONING','Zoning',200),('CONTRIB_711','Contributions (s7.11)',210)
) AS v(code,label,ord) ON true WHERE ls.code='PROPERTY_ATTRIBUTE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;

INSERT INTO property.property_attribute_type_config (attribute_value_id, has_amount, amount_label, fields)
SELECT lv.id, false, NULL,
  '[{"code":"instrument","label":"Instrument (LEP/DCP)","kind":"text"},{"code":"zone","label":"Zone","kind":"text"},{"code":"gazettal","label":"Gazettal Date","kind":"date"}]'::jsonb
  FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.code='ZONING'
ON CONFLICT (attribute_value_id) DO NOTHING;

INSERT INTO property.property_attribute_type_config (attribute_value_id, has_amount, amount_label, fields)
SELECT lv.id, true, 'Contribution ($)',
  '[{"code":"plan","label":"Contributions Plan","kind":"text"}]'::jsonb
  FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.code='CONTRIB_711'
ON CONFLICT (attribute_value_id) DO NOTHING;
