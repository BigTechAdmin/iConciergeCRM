-- Reseed the managed Event Type and Facility Type lookups to the council's real
-- taxonomy. The earlier demo placeholders are deactivated (kept for referential
-- history) and the full lists inserted. Idempotent.

-- Retire the original 0118 demo placeholders so the grids show the real lists.
UPDATE property.venue_event_type SET is_active=false
 WHERE name IN ('Private function','Community event','Training / workshop','Sporting event','Market / stall','Concert / performance');
UPDATE property.venue_facility_type SET is_active=false
 WHERE name IN ('Community Centre','Room','Sportsground','Field','Court','Park','Pavilion');

-- Event Types.
INSERT INTO property.venue_event_type (name, sort_order, is_active) VALUES
  ('Meeting', 10, true), ('Show all', 20, true), ('Playgroup', 30, true), ('Business Function', 40, true),
  ('Religious Service', 50, true), ('Soccer', 60, true), ('Cricket', 70, true), ('Rugby', 80, true),
  ('Basketball', 90, true), ('Netball', 100, true), ('Volleyball', 110, true), ('Tennis', 120, true),
  ('Hockey', 130, true), ('Touch Football', 140, true), ('AFL', 150, true), ('Wedding', 160, true),
  ('Private Function', 170, true), ('Market', 180, true)
ON CONFLICT (name) DO UPDATE SET is_active=true, sort_order=EXCLUDED.sort_order;

-- The "Alcohol will be served" custom field should be a Yes/No, not a free text box.
UPDATE property.venue_field SET field_type='yesno' WHERE field_key='liquor' AND field_type IN ('checkbox', 'text');

-- Facility Types (amenity-style descriptors used by the search + venue setup).
INSERT INTO property.venue_facility_type (name, sort_order, is_active) VALUES
  ('Reserve', 10, true), ('Air conditioning', 20, true), ('Canteen', 30, true), ('Carpet Floor', 40, true),
  ('Chairs', 50, true), ('Changerooms', 60, true), ('Kitchen', 70, true), ('Concrete Floor', 80, true),
  ('Disabled Access', 90, true), ('Indoor/Outdoor Area', 100, true), ('Parking', 110, true), ('Tables', 120, true),
  ('Stage', 130, true), ('Toilets', 140, true), ('Wi-Fi', 150, true), ('Heating', 160, true),
  ('BBQ', 170, true), ('Oval', 180, true), ('Hall', 190, true), ('Meeting Room', 200, true)
ON CONFLICT (name) DO UPDATE SET is_active=true, sort_order=EXCLUDED.sort_order;
