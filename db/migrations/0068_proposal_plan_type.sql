-- =============================================================================
-- 0068_proposal_plan_type.sql  —  subdivision method on a proposal.
--
-- A proposal can now register any subdivision method directly from its Register
-- button — not just Torrens. plan_type selects the method; aggregate_entitlement
-- carries the total unit entitlement / shares for the strata family (split evenly
-- across the proposed lots at registration).
-- =============================================================================

ALTER TABLE property.subdivision_proposal
  ADD COLUMN IF NOT EXISTS plan_type text NOT NULL DEFAULT 'torrens',   -- torrens | strata | company | part_strata
  ADD COLUMN IF NOT EXISTS aggregate_entitlement numeric;

-- -----------------------------------------------------------------------------
-- G-NAF / AS4590 structured-address code tables (Level Type + Unit Type) so an
-- address can carry standards-compliant sub-address components. Maintainable via
-- the lookup registers; usable as property fields through the Field Designer.
-- -----------------------------------------------------------------------------
INSERT INTO meta.lookup_set (code, name, is_system) VALUES
  ('LEVEL_TYPE', 'Address Level Type', true),
  ('UNIT_TYPE',  'Address Unit Type',  true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('B','Basement',10),('LG','Lower Ground Floor',20),('G','Ground Floor',30),('UG','Upper Ground Floor',40),
  ('FL','Floor',50),('L','Level',60),('M','Mezzanine',70),('P','Parking',80),('PTH','Penthouse',90),
  ('POD','Podium',100),('RT','Rooftop',110),('SB','Sub-Basement',120),('OD','Observation Deck',130)
) AS v(code,label,ord) ON true WHERE ls.code='LEVEL_TYPE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;

INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
SELECT ls.id, v.code, v.label, v.ord FROM meta.lookup_set ls JOIN (VALUES
  ('U','Unit',10),('APT','Apartment',20),('FLAT','Flat',30),('SE','Suite',40),('SHOP','Shop',50),
  ('OFF','Office',60),('ROOM','Room',70),('VLLA','Villa',80),('TNHS','Townhouse',90),('STU','Studio',100),
  ('FCTY','Factory',110),('WHSE','Warehouse',120),('KSK','Kiosk',130),('STR','Store',140),('SITE','Site',150),('MB','Marine Berth',160)
) AS v(code,label,ord) ON true WHERE ls.code='UNIT_TYPE'
ON CONFLICT (lookup_set_id, code) DO NOTHING;
