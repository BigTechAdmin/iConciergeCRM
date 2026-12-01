-- =============================================================================
-- 0202_public_holiday_jurisdiction.sql
--
-- PUBLIC HOLIDAYS — giving the table somewhere to put "the appropriate state".
--
-- What was here (migration 0160) was three columns: id, holiday_date UNIQUE, and
-- a nullable name. Two things follow from that, and both are defects rather than
-- gaps:
--
--  1. THERE IS NO JURISDICTION COLUMN, so the register cannot express which
--     state's holidays these are — not incompletely, but at all. A council in
--     Victoria and a council in New South Wales were being asked to keep the same
--     undifferentiated list, and any attempt to fill it automatically had nothing
--     to fill it *for*.
--
--  2. holiday_date IS GLOBALLY UNIQUE, which says two jurisdictions may not share
--     a date. They share almost all of them: every state has Christmas Day. The
--     constraint is not merely too tight, it is the opposite of the truth, and it
--     had to go before anything else could be built.
--
-- Why this matters more than a configuration screen usually does: seed
-- db/seed/0066_award_rules.sql line 37 sets `public_holiday` to a 2.5000
-- multiplier under cl. 22 of the Local Government (State) Award, and
-- apps/api/src/payroll/payroll.service.ts reads this table to decide which
-- timesheet hours get it. A holiday missing from here UNDERPAYS an outdoor crew;
-- an invented one OVERPAYS. Rostering and every statutory "working days" clock
-- read it too.
--
-- ---- The new columns, and what each one is for ------------------------------
--
--   jurisdiction        Which state or territory. NSW … ACT. The council's own
--                       comes from platform.council.jurisdiction, which the
--                       Council Identity screen already sets — so nobody is asked
--                       for it twice.
--
--   holiday_kind        'public' | 'bank' | 'part_day' | 'regional'. NOT
--                       decoration: only 'public' is paid at the public-holiday
--                       rate. The NSW and ACT August bank holiday binds banks, not
--                       councils; South Australia's and the Northern Territory's
--                       Christmas Eve holidays run from 7pm, and the award
--                       interpreter works in whole days, so paying either at 2.5x
--                       for the whole day would be wrong. Before this column
--                       there was no way to write either of them down at all
--                       except as a full public holiday.
--
--   source              'computed' | 'proclaimed' | 'imported' | 'manual'. Where
--                       the row came from, so the register can say so and so the
--                       recompute knows what it is allowed to touch.
--
--   rule_code           The rule that generated the row — 'nsw.boxing_day',
--                       'vic.melbourne_cup'. Identity of the RULE, not of the
--                       date, which is what lets a recompute update its own row
--                       rather than adding a second one, and lets a date that
--                       moves leave no orphan behind. NULL on anything a human
--                       or an import produced.
--
--   region              A district or LGA, for the holidays that are not
--                       statewide: Tasmania's show days, the Brisbane Ekka, the
--                       five Northern Territory show days. NULL means the whole
--                       jurisdiction.
--
--   starts_at_time      Part-day holidays only (SA/NT 19:00, QLD 18:00).
--
--   is_observed         Suppression that KEEPS the row. A council that does not
--                       observe a particular day switches it off and the row
--                       stays visible with its history, instead of being deleted
--                       and silently re-created by the next recompute.
--
--   needs_confirmation  The date is a PATTERN, not a statute. Western Australia's
--                       King's Birthday is proclaimed annually by the Governor:
--                       usually the last Monday in September, but in 2024 it was
--                       Monday 23 September when the last Monday was the 30th. A
--                       row like that must not look as certain as Christmas Day.
--
--   manually_edited     The one that protects a person's work — see the trigger
--                       at the bottom of this file.
--
-- ---- The uniqueness constraint, and why it is TWO PARTIAL INDEXES ------------
--
-- The old UNIQUE(holiday_date) is dropped. The natural key of a computed row is
-- (jurisdiction, holiday_date, rule_code): one row per rule per date per state.
-- But rule_code is NULL for every hand-entered and imported row, and a NULL does
-- not collide with itself in a composite UNIQUE in PostgreSQL — so a single
-- constraint would silently permit unlimited duplicate manual rows while
-- appearing to prevent them. This codebase has been caught by exactly that
-- before, on notification_preference, and the fix was the same shape: two
-- PARTIAL unique indexes, each covering the rows whose key is actually complete.
--
--   ux_public_holiday_rule    (jurisdiction, holiday_date, rule_code)
--                             WHERE rule_code IS NOT NULL
--     One row per rule per date per state. This is what makes a recompute
--     idempotent — ON CONFLICT finds the row it wrote last time.
--
--   ux_public_holiday_manual  (jurisdiction, holiday_date, lower(name))
--                             WHERE rule_code IS NULL
--     A hand-entered holiday is identified by its NAME on that date in that
--     state. That stops somebody typing "Australia Day" twice, still allows a
--     second, differently-named holiday on the same day (a district show day
--     landing on a statewide one), and deliberately does not collide with the
--     computed row for the same date — a council adding a local proclaimed
--     holiday on Boxing Day must not be refused because Boxing Day exists.
--
-- ---- Existing rows are migrated, not dropped --------------------------------
-- A council upgrading has hand-entered holidays in here and must not lose them.
-- Everything present is given the council's own jurisdiction and marked as hand
-- entered AND manually_edited, so no later computation can touch it.
--
-- The one exception is the three rows LGERP itself shipped in
-- db/seed/0064_people_suite_demo.sql (Australia Day, Anzac Day and Christmas Day
-- 2026). Those are ours, not the council's, and their dates are exactly what the
-- NSW rules produce — so they are adopted as computed rows with their proper rule
-- codes and the recompute reconciles with them instead of adding three
-- duplicates. Matched on date AND name: a council that renamed one has edited it,
-- so it falls through and is protected as their own.
--
-- Additive and idempotent throughout (ADD COLUMN IF NOT EXISTS, CREATE INDEX IF
-- NOT EXISTS, DROP TRIGGER IF EXISTS before CREATE), so re-running changes
-- nothing.
-- =============================================================================

-- ---- 0. Reading platform.council.jurisdiction safely ------------------------
-- The Council Identity screen validates that column as `^[A-Za-z ]{2,40}$` — so
-- a real council may perfectly legally have typed "New South Wales", "Victoria"
-- or "Qld" in there. Every SQL site that compares it to a state code therefore
-- has to normalise it, and there are several of them (this migration's backfill,
-- the payroll engine's holiday read, the migration readiness checklist). One
-- function, so they cannot disagree.
--
-- It mirrors toStateCode() in apps/api/src/public-holidays/holiday-rules.ts, and
-- falls back to NSW rather than NULL for the same reason that function does: the
-- product ships configured for a NSW council, and a pay run that finds no
-- holidays at all because somebody typed "N.S.W." is a worse failure than one
-- that assumes the shipped default and shows it on the screen.
CREATE OR REPLACE FUNCTION property.state_code(raw text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE upper(btrim(coalesce(raw, '')))
    WHEN 'NSW' THEN 'NSW' WHEN 'NEW SOUTH WALES' THEN 'NSW'
    WHEN 'VIC' THEN 'VIC' WHEN 'VICTORIA' THEN 'VIC'
    WHEN 'QLD' THEN 'QLD' WHEN 'QUEENSLAND' THEN 'QLD'
    WHEN 'SA'  THEN 'SA'  WHEN 'SOUTH AUSTRALIA' THEN 'SA'
    WHEN 'WA'  THEN 'WA'  WHEN 'WESTERN AUSTRALIA' THEN 'WA'
    WHEN 'TAS' THEN 'TAS' WHEN 'TASMANIA' THEN 'TAS'
    WHEN 'NT'  THEN 'NT'  WHEN 'NORTHERN TERRITORY' THEN 'NT'
    WHEN 'ACT' THEN 'ACT' WHEN 'AUSTRALIAN CAPITAL TERRITORY' THEN 'ACT'
    ELSE 'NSW'
  END;
$$;

/** The council's own state, normalised. One place, used by everything. */
CREATE OR REPLACE FUNCTION property.council_state_code() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT property.state_code((SELECT c.jurisdiction FROM platform.council c ORDER BY c.created_at LIMIT 1));
$$;

-- ---- 1. The columns ---------------------------------------------------------
ALTER TABLE property.public_holiday
  ADD COLUMN IF NOT EXISTS jurisdiction       text,
  ADD COLUMN IF NOT EXISTS holiday_kind       text        NOT NULL DEFAULT 'public',
  ADD COLUMN IF NOT EXISTS source             text        NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS rule_code          text,
  ADD COLUMN IF NOT EXISTS region             text,
  ADD COLUMN IF NOT EXISTS starts_at_time     time,
  ADD COLUMN IF NOT EXISTS is_observed        boolean     NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS needs_confirmation boolean     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS manually_edited    boolean     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS note               text,
  ADD COLUMN IF NOT EXISTS created_at         timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at         timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_by         uuid,
  ADD COLUMN IF NOT EXISTS updated_by         uuid;

-- ---- 2. Migrate what is already there ---------------------------------------
-- A name was nullable and the screen never required one; a row with no name is
-- unreadable in a register, so give it one rather than refusing the NOT NULL.
UPDATE property.public_holiday
   SET name = 'Public holiday'
 WHERE name IS NULL OR btrim(name) = '';

-- Everything already in the table predates this migration, so it was typed in by
-- somebody at the council (or shipped by us — handled next). Give it the
-- council's own jurisdiction and lock it against the recompute.
UPDATE property.public_holiday
   SET jurisdiction    = property.council_state_code(),
       source          = 'manual',
       manually_edited = true
 WHERE jurisdiction IS NULL;

-- …except the three rows LGERP shipped. Adopt them as the computed rows they
-- describe, so a recompute reconciles rather than duplicating. Anything renamed
-- or moved does not match and stays protected above.
UPDATE property.public_holiday h
   SET source = 'computed', manually_edited = false, rule_code = v.rule_code
  FROM (VALUES
         (DATE '2026-01-26', 'Australia Day',  'nsw.australia_day'),
         (DATE '2026-04-25', 'Anzac Day',      'nsw.anzac_day'),
         (DATE '2026-12-25', 'Christmas Day',  'nsw.christmas_day')
       ) AS v(holiday_date, name, rule_code)
 WHERE h.holiday_date = v.holiday_date
   AND h.name         = v.name
   AND h.jurisdiction = 'NSW'
   AND h.rule_code IS NULL;

-- ---- 3. Constraints ---------------------------------------------------------
ALTER TABLE property.public_holiday
  ALTER COLUMN jurisdiction SET NOT NULL,
  ALTER COLUMN name         SET NOT NULL;

-- The global UNIQUE(holiday_date). Two states share almost every date, so this
-- constraint asserted something false. Named by lookup rather than by a guessed
-- constraint name, because 0160 created it inline and PostgreSQL chose the name.
DO $$
DECLARE cname text;
BEGIN
  SELECT con.conname INTO cname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = rel.relnamespace
   WHERE ns.nspname = 'property' AND rel.relname = 'public_holiday'
     AND con.contype = 'u' AND array_length(con.conkey, 1) = 1
     AND con.conkey[1] = (SELECT attnum FROM pg_attribute
                           WHERE attrelid = rel.oid AND attname = 'holiday_date');
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE property.public_holiday DROP CONSTRAINT %I', cname);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'public_holiday_jurisdiction_chk') THEN
    ALTER TABLE property.public_holiday ADD CONSTRAINT public_holiday_jurisdiction_chk
      CHECK (jurisdiction IN ('NSW','VIC','QLD','SA','WA','TAS','NT','ACT'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'public_holiday_kind_chk') THEN
    ALTER TABLE property.public_holiday ADD CONSTRAINT public_holiday_kind_chk
      CHECK (holiday_kind IN ('public','bank','part_day','regional'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'public_holiday_source_chk') THEN
    ALTER TABLE property.public_holiday ADD CONSTRAINT public_holiday_source_chk
      CHECK (source IN ('computed','proclaimed','imported','manual'));
  END IF;
END $$;

-- The two partial unique indexes — see the note at the top of this file for why
-- one composite UNIQUE would not have worked.
CREATE UNIQUE INDEX IF NOT EXISTS ux_public_holiday_rule
    ON property.public_holiday (jurisdiction, holiday_date, rule_code)
 WHERE rule_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_public_holiday_manual
    ON property.public_holiday (jurisdiction, holiday_date, lower(name))
 WHERE rule_code IS NULL;

-- The read the payroll engine and every "working days" clock make: this
-- jurisdiction, this date range, observed. Without it they sequentially scan a
-- table that grows by ~15 rows per state per year forever.
CREATE INDEX IF NOT EXISTS ix_public_holiday_lookup
    ON property.public_holiday (jurisdiction, holiday_date)
 WHERE is_observed;

-- ---- 4. THE HAND-EDIT LATCH -------------------------------------------------
-- The property most likely to be got wrong, so it is enforced at the TABLE and
-- not in a service: a row a person entered or changed must never be silently
-- overwritten by a later computation.
--
-- The rule the trigger encodes:
--   • INSERT — anything whose source is not 'computed' was put there by a person
--     or an import, so it is latched immediately.
--   • UPDATE — any update that is NOT part of a recompute is a person changing
--     this row (through the screen, or from a psql prompt), so it latches. The
--     recompute announces itself by setting `app.holiday_recompute` on its own
--     transaction, exactly as the bulk loader announces itself with
--     `app.bulk_load` in migration 0198.
--
-- So the flag cannot be forgotten by a caller and cannot be set by accident, and
-- the recompute's own rule — never touch a row where manually_edited — has
-- something trustworthy to test.
CREATE OR REPLACE FUNCTION property.public_holiday_latch() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source IS DISTINCT FROM 'computed' THEN
      NEW.manually_edited := true;
    END IF;
    RETURN NEW;
  END IF;
  NEW.updated_at := now();
  IF coalesce(current_setting('app.holiday_recompute', true), '') <> 'on' THEN
    NEW.manually_edited := true;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_public_holiday_latch ON property.public_holiday;
CREATE TRIGGER trg_public_holiday_latch
  BEFORE INSERT OR UPDATE ON property.public_holiday
  FOR EACH ROW EXECUTE FUNCTION property.public_holiday_latch();

COMMENT ON TABLE property.public_holiday IS
  'Public holidays by state/territory. Rows with source=''computed'' are generated from the statutory rules in apps/api/src/public-holidays/holiday-rules.ts and are refreshed on a schedule; everything else is entered by hand or imported. Only holiday_kind=''public'' (and an observed ''regional'') is paid at the award public-holiday rate.';
