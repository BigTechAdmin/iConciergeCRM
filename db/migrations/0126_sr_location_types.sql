-- =============================================================================
-- 0126_sr_location_types.sql — configurable "Location Type" for service requests.
--
--   When a resident lodges a request they first choose HOW they're describing the
--   location. The list is council-configurable (a table, not a hard-coded enum),
--   seeded with the standard NSW options. Each option carries an `input` hint so
--   the app knows what to ask for next (a linked property, a typed address, a
--   street, a suburb, a council asset, or nothing).
--
--   The chosen option's code is stored in the existing
--   `service_request.location_kind` column — no data migration needed.
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.sr_location_type (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  label       text NOT NULL,
  -- what the app should collect for this option:
  --   property | address | street | suburb | asset | none
  input       text NOT NULL DEFAULT 'address',
  sort_order  int  NOT NULL DEFAULT 100,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO property.sr_location_type (code, label, input, sort_order) VALUES
  ('linked_property', 'Linked Properties',            'property', 10),
  ('address',         'Address',                      'address',  20),
  ('asset',           'Council Asset, Park or Reserve','asset',   30),
  ('street',          'Street Name only',             'street',   40),
  ('suburb',          'Suburb',                       'suburb',   50),
  ('town_centre',     'Town Centre',                  'suburb',   60),
  ('none',            'No Location',                  'none',     70)
ON CONFLICT (code) DO NOTHING;
