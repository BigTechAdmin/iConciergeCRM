-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0055_venue_hire.sql — demo bookable venues (with hire rates, bonds and custom
-- fields) so the Venue Hire module has real content out of the box. Idempotent
-- (seeds once, keyed by "no venue exists").
-- =============================================================================
DO $$
DECLARE
  v_hall uuid;
  v_room uuid;
  v_appr boolean := NULL;
BEGIN
  IF EXISTS (SELECT 1 FROM property.venue) THEN RETURN; END IF;

  -- requires_approval: NULL where the schema allows it. NULL means "inherit the
  -- council-wide setting" (migration 0284), and that setting ships as pay-now,
  -- so a resident books a hall in the demonstration data and pays for it in the
  -- same sitting. A council that wants the other process sets it once under
  -- Venues & Fields > Settings, or on one venue in that venue's own editor.
  --
  -- It is computed rather than written literally because this seed also runs
  -- against the schema of a council that has NOT yet taken migration 0284,
  -- where the column is still NOT NULL (the permits suite builds exactly that
  -- state to prove an upgrade works). There, true is the only legal value, and
  -- 0284 converts it to NULL when the council does upgrade.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema='property' AND table_name='venue'
                AND column_name='requires_approval' AND is_nullable='NO') THEN
    v_appr := true;
  END IF;

  INSERT INTO property.venue (code, name, description, location_text, capacity, hourly_rate, daily_rate, session_rate, bond_amount, fee_taxable, requires_approval, min_hours, sort_order, category, tags, amenities)
  VALUES ('VEN_TOWNHALL', 'Town Hall', 'Heritage main hall with stage and kitchen.', '135 Rusden St, Armidale', 200, 55.00, 350.00, 0, 500.00, true, v_appr, 2, 10, 'Hall', 'Functions,Weddings,Performances', '["kitchen","restroom","tables","chairs","aircon","av","parking","disabled","stage"]'::jsonb)
  RETURNING id INTO v_hall;

  INSERT INTO property.venue (code, name, description, location_text, capacity, hourly_rate, daily_rate, session_rate, bond_amount, fee_taxable, requires_approval, min_hours, sort_order, category, tags, amenities)
  VALUES ('VEN_MEETING', 'Community Meeting Room', 'Small meeting room with AV and tea/coffee.', '158 Beardy St, Armidale', 30, 25.00, 150.00, 90.00, 100.00, true, v_appr, 1, 20, 'Meeting room', 'Meetings,Workshops,Training', '["restroom","tables","chairs","aircon","av","wifi","disabled"]'::jsonb)
  RETURNING id INTO v_room;

  -- Note: event type is captured by the module's managed "Event type" lookup on the
  -- booking itself, so we deliberately do NOT seed a duplicate 'event_type' custom field.
  -- Custom fields here are things the managed lookups don't cover.
  INSERT INTO property.venue_field (venue_id, seq, field_key, label, field_type, options, is_required, help_text, show_public) VALUES
    (v_hall, 1, 'on_site_contact', 'Responsible person on the day', 'text', NULL, true, 'Who will be the on-site contact during the event?', true),
    (v_hall, 2, 'liquor', 'Alcohol will be served', 'yesno', NULL, false, 'A liquor licence may be required.', true),
    (v_room, 1, 'attendee_org', 'Organisation / group', 'text', NULL, false, NULL, true);
END $$;
-- @demo-end
