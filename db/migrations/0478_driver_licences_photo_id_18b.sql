-- =============================================================================
-- 0478: Driver licences and photo identity cards (build 18b, the third of the
-- Norfolk Island build-outs).
--
-- Until now a driver licence and a photo identity card were generic licence
-- records with a fee: no classes, no tests, no demerit points, no card. This
-- is the register.
--
--   dl_test         a knowledge test, a driving test (for a class) or an
--                   eyesight check, passed or failed
--   dl_licence      one person's licence: number, status, expiry, conditions,
--                   and the card printed for it (each reprint a new version)
--   dl_licence_class the classes the licence carries, each granted on the
--                   tests it relied on
--   dl_demerit      demerit points recorded against the licence, each counting
--                   for the period the council sets
--   dl_suspension   a suspension or disqualification, from and to, and why
--   photo_id_card   a photo identity card: the proof of identity sighted, the
--                   photo, the card printed
--   dl_fee          the council's fees and rules (licence by term, adding a
--                   class, a test, a replacement card, a photo card; how long
--                   a test or an eyesight check can be relied on; the demerit
--                   threshold and period), used only once confirmed
-- =============================================================================

CREATE TABLE IF NOT EXISTS property.dl_test (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES property.customer(id),
  kind         text NOT NULL,
  class_code   text,
  tested_on    date NOT NULL,
  examiner     text NOT NULL,
  result       text NOT NULL,
  notes        text,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_test_kind_chk CHECK (kind IN ('knowledge','driving','eyesight')),
  CONSTRAINT dl_test_result_chk CHECK (result IN ('pass','fail')),
  CONSTRAINT dl_test_class_chk CHECK (kind = 'eyesight' OR class_code IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ix_dl_test_customer ON property.dl_test (customer_id, kind, tested_on DESC);

CREATE TABLE IF NOT EXISTS property.dl_licence (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_number   text NOT NULL UNIQUE,
  customer_id      uuid NOT NULL REFERENCES property.customer(id),
  status           text NOT NULL DEFAULT 'current',
  issued_on        date NOT NULL DEFAULT current_date,
  expires_on       date NOT NULL,
  conditions       text,
  card_version     integer NOT NULL DEFAULT 0,
  card_printed_at  timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_licence_status_chk CHECK (status IN ('current','suspended','cancelled','expired','disqualified')),
  CONSTRAINT dl_licence_dates_chk CHECK (expires_on > issued_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dl_licence_customer_live ON property.dl_licence (customer_id) WHERE status IN ('current','suspended','disqualified');

CREATE TABLE IF NOT EXISTS property.dl_licence_class (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id        uuid NOT NULL REFERENCES property.dl_licence(id),
  class_code        text NOT NULL,
  granted_on        date NOT NULL DEFAULT current_date,
  knowledge_test_id uuid REFERENCES property.dl_test(id),
  driving_test_id   uuid REFERENCES property.dl_test(id),
  removed_on        date,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_licence_class_code_chk CHECK (class_code IN ('C','R','LR','MR','HR','HC','MC'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dl_licence_class ON property.dl_licence_class (licence_id, class_code) WHERE removed_on IS NULL;

CREATE TABLE IF NOT EXISTS property.dl_demerit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id    uuid NOT NULL REFERENCES property.dl_licence(id),
  points        integer NOT NULL,
  offence       text NOT NULL,
  offence_date  date NOT NULL,
  counts_until  date NOT NULL,
  reference     text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_demerit_points_chk CHECK (points BETWEEN 1 AND 20)
);
CREATE INDEX IF NOT EXISTS ix_dl_demerit_licence ON property.dl_demerit (licence_id, counts_until);

CREATE TABLE IF NOT EXISTS property.dl_suspension (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  licence_id   uuid NOT NULL REFERENCES property.dl_licence(id),
  kind         text NOT NULL,
  from_date    date NOT NULL,
  to_date      date,
  reason       text NOT NULL,
  lifted_on    date,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_suspension_kind_chk CHECK (kind IN ('demerit','court','medical','unpaid','other','disqualification')),
  CONSTRAINT dl_suspension_dates_chk CHECK (to_date IS NULL OR to_date >= from_date)
);

CREATE TABLE IF NOT EXISTS property.photo_id_card (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_number      text NOT NULL UNIQUE,
  customer_id      uuid NOT NULL REFERENCES property.customer(id),
  status           text NOT NULL DEFAULT 'current',
  issued_on        date NOT NULL DEFAULT current_date,
  expires_on       date NOT NULL,
  poi_documents    text NOT NULL,
  photo_taken      boolean NOT NULL DEFAULT false,
  card_version     integer NOT NULL DEFAULT 0,
  card_printed_at  timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT photo_id_card_status_chk CHECK (status IN ('current','cancelled','expired','lost'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_photo_id_card_customer_live ON property.photo_id_card (customer_id) WHERE status = 'current';

CREATE TABLE IF NOT EXISTS property.dl_fee (
  code          text PRIMARY KEY,
  label         text NOT NULL,
  amount        numeric(12,2),
  confirmed_at  timestamptz,
  confirmed_by  uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dl_fee_amount_chk CHECK (amount IS NULL OR amount >= 0)
);
INSERT INTO property.dl_fee (code, label) VALUES
  ('licence:1', 'Driver licence, 1 year'), ('licence:3', 'Driver licence, 3 years'), ('licence:5', 'Driver licence, 5 years'),
  ('class_add', 'Adding a class to a licence'), ('test:knowledge', 'Knowledge test'), ('test:driving', 'Driving test'),
  ('replacement', 'Replacement licence card'), ('photo_id:5', 'Photo identity card, 5 years'), ('photo_id_replacement', 'Replacement photo identity card'),
  ('test_valid_days', 'Days a passed knowledge or driving test can be relied on'),
  ('eyesight_valid_days', 'Days a passed eyesight check can be relied on'),
  ('demerit_threshold', 'Demerit points that bring a licence up for suspension'),
  ('demerit_years', 'Years a demerit point counts for'),
  ('photo_id_needs_no_licence', 'A photo card only for someone without a current driver licence (1 yes, 0 no)')
ON CONFLICT (code) DO NOTHING;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['dl_test','dl_licence','dl_licence_class','dl_demerit','dl_suspension','photo_id_card','dl_fee'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;

INSERT INTO meta.sequence_generator (code, name, prefix, next_value, min_digits) VALUES
  ('DL_NUMBER', 'Driver licence number', 'DL', 1, 7),
  ('PID_NUMBER', 'Photo identity card number', 'PID', 1, 7)
ON CONFLICT (code) DO NOTHING;

-- The generic driver licence and photo card services are replaced by the register.
UPDATE property.csvc_type SET is_active = false, resident_online = false, updated_at = now()
 WHERE code IN ('NIRC-DRIVER','NIRC-PHOTOID') AND (is_active OR resident_online);
