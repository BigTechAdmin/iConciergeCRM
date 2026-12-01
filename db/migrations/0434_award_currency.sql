/* =============================================================================
 * 0434 KEEPING THE AWARD CURRENT (WF-B1)
 *
 * The award a council pays under is a published instrument with a date it was
 * made, a date it starts, a term, increases that fall due on set dates, and a
 * day it is due to be replaced. LGERP held the rules and the rates but not the
 * award itself, so nothing could say "an increase is due in three weeks and
 * nobody has loaded it" or "this award expires in four months".
 *
 *   award_register  one row per award version: serial, Gazette reference,
 *                   made, operative from, nominal expiry, and which version
 *                   replaced it. Loaded from an award pack.
 *   award_increase  the increases the award itself sets, each with the first
 *                   date it can apply. Loading a pack drafts a schedule of pay
 *                   rates for each, for a second officer to approve.
 *   award_minimum   Table 1: the award's minimum rate for each band and level,
 *                   so the council's own salary system can be checked against
 *                   it.
 *   award_pack_load every pack loaded: who, when, its fingerprint and whether
 *                   its signature checked.
 *
 * An award pack is a JSON file BTC signs (Ed25519) each time the IRC makes or
 * varies an award. Every release carries the latest one; a pack can also be
 * loaded on its own between releases. A pack never changes how anyone is paid
 * by itself: it drafts rule sets and pay rate schedules, and those still need
 * a second officer's approval, exactly as one typed in by hand.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.award_register (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award           text NOT NULL UNIQUE,
  family          text NOT NULL,
  serial          text,
  gazette_ref     text,
  made_on         date,
  operative_from  date NOT NULL,
  nominal_expiry  date,
  superseded_by   text,
  source          text,
  summary         text,
  pack_version    text,
  pending         text[] NOT NULL DEFAULT '{}',
  loaded_at       timestamptz NOT NULL DEFAULT now(),
  loaded_by       uuid,
  CONSTRAINT award_register_dates_chk CHECK (nominal_expiry IS NULL OR nominal_expiry > operative_from)
);
CREATE TABLE IF NOT EXISTS property.award_increase (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award           text NOT NULL REFERENCES property.award_register(award) ON DELETE CASCADE ON UPDATE CASCADE,
  applies_from    date NOT NULL,
  percent         numeric(7,4) NOT NULL CHECK (percent > 0 AND percent < 50),
  basis           text NOT NULL DEFAULT 'first_full_pay_period' CHECK (basis IN ('first_full_pay_period','date')),
  schedule_date   date,
  included_reason text,
  included_by     uuid,
  note            text,
  UNIQUE (award, applies_from)
);
CREATE TABLE IF NOT EXISTS property.award_minimum (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award           text NOT NULL REFERENCES property.award_register(award) ON DELETE CASCADE ON UPDATE CASCADE,
  applies_from    date NOT NULL,
  band            text NOT NULL,
  level           text NOT NULL,
  description     text,
  weekly_rate     numeric(12,2) NOT NULL CHECK (weekly_rate > 0),
  UNIQUE (award, applies_from, band, level)
);
CREATE TABLE IF NOT EXISTS property.award_allowance (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award           text NOT NULL REFERENCES property.award_register(award) ON DELETE CASCADE ON UPDATE CASCADE,
  applies_from    date NOT NULL,
  clause          text NOT NULL,
  item            text NOT NULL,
  amount          numeric(12,4),
  unit            text,
  pending         boolean NOT NULL DEFAULT false,
  UNIQUE (award, applies_from, clause, item)
);
CREATE TABLE IF NOT EXISTS property.award_pack_load (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award           text NOT NULL,
  pack_version    text NOT NULL,
  pack_sha        text NOT NULL,
  key_id          text,
  signature_ok    boolean NOT NULL,
  source          text NOT NULL DEFAULT 'release' CHECK (source IN ('release','file')),
  result          jsonb,
  loaded_by       uuid,
  loaded_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE property.award_rule ADD COLUMN IF NOT EXISTS verified boolean NOT NULL DEFAULT true;

-- The seeded set dated 1 July 2026 was named for the 2023 award, which the
-- 2026 award replaced from that date, and three of its figures were marked to
-- verify. Say so in the data rather than only in a comment.
UPDATE property.award_rule SET verified = false WHERE note ILIKE '%verify%';

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['award_register','award_increase','award_minimum','award_allowance','award_pack_load'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%1$s ON property.%1$s', t);
    EXECUTE format('CREATE TRIGGER trg_audit_%1$s AFTER INSERT OR UPDATE OR DELETE ON property.%1$s FOR EACH ROW EXECUTE FUNCTION audit.log_change()', t);
  END LOOP;
END $$;
