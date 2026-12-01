-- =============================================================================
-- 0013_rates_nsw.sql  —  NSW rating configuration + worked history.
--
-- Seeds the configurable rating engine with a NSW rule set and builds a realistic
-- 7-year history so the register has something to show:
--   * rating categories (Residential / Business / Farmland / Mining / Mixed)
--   * charge types (Ordinary ad-valorem rate, Domestic Waste, Stormwater levy)
--   * 7 financial years, ending with the one that covers the day this seed runs
--   * per-year rate configuration for every category × charge
--   * a rate assessment for each sample property (permanent number, ratepayer =
--     the property's current owner) with charges raised for all 7 years.
-- Idempotent: safe to re-run.
-- =============================================================================

-- ---- Rating categories -------------------------------------------------------
INSERT INTO property.rating_category (code, name, jurisdiction, description, sort_order)
SELECT v.code, v.name, 'NSW', v.descr, v.ord FROM (VALUES
    ('RESIDENTIAL', 'Residential',       'Land used or zoned for residential purposes', 10),
    ('BUSINESS',    'Business',          'Land used or zoned for business/commercial',  20),
    ('FARMLAND',    'Farmland',          'Land used for primary production',             30),
    ('MINING',      'Mining',            'Land used for coal or metalliferous mining',   40),
    ('MIXED',       'Mixed Development',  'Mixed residential/business development',        50)
) AS v(code,name,descr,ord)
WHERE NOT EXISTS (SELECT 1 FROM property.rating_category rc WHERE rc.code = v.code);

-- ---- Charge / levy types -----------------------------------------------------
INSERT INTO property.rate_charge (code, name, charge_kind, calc_method, value_basis, unit, sort_order)
SELECT v.code, v.name, v.kind, v.method, v.basis, v.unit, v.ord FROM (VALUES
    ('ORD_GEN',    'Ordinary Rate',                     'general',       'ad_valorem', 'land_value', 'per $ land value', 10),
    ('DWM',        'Domestic Waste Management Charge',    'waste',         'fixed',      NULL,         'per service',      20),
    ('STORMWATER', 'Stormwater Management Service Charge','environmental', 'fixed',      NULL,         'per assessment',   30)
) AS v(code,name,kind,method,basis,unit,ord)
WHERE NOT EXISTS (SELECT 1 FROM property.rate_charge rc WHERE rc.code = v.code);

-- ---- Financial years — SEVEN, ending with the one that covers TODAY ---------
--
-- These used to be seven hard-coded literals ending at 2025/26. That year ended
-- on 30 June 2026, so from 1 July 2026 a council installing the demo got three
-- readiness FAILs on its first morning — no financial year covers today, no
-- fees adopted for this year, no rating structure for this year — and could not
-- levy rates at all until somebody hand-created the year. The seed had not
-- changed; the shelf it sat on had. `db/seed/0069_roster_demo.sql` had exactly
-- this bug and was fixed the same way, so this is a class, not an incident:
-- **a demo seed must date itself off the day it runs, never off the day it was
-- written.**
--
-- NSW rating and financial years run 1 July → 30 June, so "the current year"
-- starts in THIS calendar year from July onward and in the PREVIOUS one before
-- it. Six closed years of history behind it keeps the register, the arrears
-- demo and the seven-year charge history meaningful; the rate pegs are the real
-- NSW sequence, applied newest-first, so the current year always carries the
-- most recent peg.
WITH cur AS (
  SELECT CASE WHEN date_part('month', current_date) >= 7
              THEN date_part('year', current_date)::int
              ELSE date_part('year', current_date)::int - 1 END AS sy
), yrs AS (
  SELECT g AS back,
         make_date(cur.sy - g, 7, 1)      AS sd,
         make_date(cur.sy - g + 1, 6, 30) AS ed,
         (ARRAY[3.8, 4.9, 3.7, 0.7, 2.0, 2.6, 2.7])[g + 1] AS peg
    FROM cur, generate_series(0, 6) AS g
)
INSERT INTO property.financial_year (code, label, start_date, end_date, status, rate_peg_percent, is_current)
SELECT to_char(y.sd, 'YYYY') || '/' || to_char(y.ed, 'YY'),
       to_char(y.sd, 'YYYY') || '/' || to_char(y.ed, 'YYYY') || ' Rating Year',
       y.sd, y.ed,
       CASE WHEN y.back = 0 THEN 'open' ELSE 'closed' END,
       y.peg, (y.back = 0)
  FROM yrs y
 WHERE NOT EXISTS (SELECT 1 FROM property.financial_year fy
                    WHERE fy.code = to_char(y.sd, 'YYYY') || '/' || to_char(y.ed, 'YY'));

-- Exactly one year is "current", and it is the one today falls in. Stated as a
-- correction rather than only as an insert, so re-seeding an install that has
-- rolled over a 30 June moves the flag instead of leaving two years current (or
-- none) — which is what every screen that defaults to "the current year" reads.
UPDATE property.financial_year
   SET is_current = (current_date BETWEEN start_date AND end_date)
 WHERE is_current IS DISTINCT FROM (current_date BETWEEN start_date AND end_date);

-- ---- Per-year rate configuration --------------------------------------------
-- Current-year rate-in-$, base and minimum per category, then scaled back
-- across prior years by a simple factor so history looks realistic.
DO $$
DECLARE
  fy        record;
  cat       record;
  chg_ord   uuid := (SELECT id FROM property.rate_charge WHERE code='ORD_GEN');
  chg_dwm   uuid := (SELECT id FROM property.rate_charge WHERE code='DWM');
  chg_storm uuid := (SELECT id FROM property.rate_charge WHERE code='STORMWATER');
  -- the newest year's index; derived, not the literal 6, so the ramp still ends
  -- at 1.00 on the current year however many years the register holds.
  last_idx  int := GREATEST((SELECT count(*)::int FROM property.financial_year) - 1, 1);
  yr_idx    int;
  factor    numeric;
  base_rate numeric;
  base_min  numeric;
  dwm_amt   numeric;
BEGIN
  FOR fy IN SELECT id, code FROM property.financial_year ORDER BY code LOOP
    -- 0 for the oldest year … last_idx for the current one
    yr_idx := (SELECT count(*) FROM property.financial_year f2 WHERE f2.code < fy.code);
    factor := 1 - 0.025 * (last_idx - yr_idx);       -- ~0.85 oldest … 1.00 current
    dwm_amt := round(480 * factor, 0);               -- domestic waste per year

    FOR cat IN SELECT id, code FROM property.rating_category LOOP
      -- current-year ordinary rate-in-$ and minimum per category
      base_rate := CASE cat.code
        WHEN 'RESIDENTIAL' THEN 0.00184 WHEN 'BUSINESS' THEN 0.00456
        WHEN 'FARMLAND'    THEN 0.00142 WHEN 'MINING'   THEN 0.00520
        ELSE 0.00320 END;
      base_min := CASE cat.code
        WHEN 'BUSINESS' THEN 1400 WHEN 'MINING' THEN 1400
        WHEN 'MIXED'    THEN 1300 ELSE 1160 END;

      -- Ordinary ad-valorem rate
      INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, rate_in_dollar, base_amount, minimum_amount, value_basis)
      SELECT fy.id, cat.id, chg_ord, true, round(base_rate * factor, 6), 0, round(base_min * factor, 0), 'land_value'
      WHERE NOT EXISTS (SELECT 1 FROM property.rate_config rc WHERE rc.financial_year_id=fy.id AND rc.rating_category_id=cat.id AND rc.rate_charge_id=chg_ord);

      -- Domestic waste (residential + mixed only)
      IF cat.code IN ('RESIDENTIAL','MIXED') THEN
        INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, fixed_amount)
        SELECT fy.id, cat.id, chg_dwm, false, dwm_amt
        WHERE NOT EXISTS (SELECT 1 FROM property.rate_config rc WHERE rc.financial_year_id=fy.id AND rc.rating_category_id=cat.id AND rc.rate_charge_id=chg_dwm);
      END IF;

      -- Stormwater levy (all categories, flat $25)
      INSERT INTO property.rate_config (financial_year_id, rating_category_id, rate_charge_id, ad_valorem, fixed_amount)
      SELECT fy.id, cat.id, chg_storm, false, 25
      WHERE NOT EXISTS (SELECT 1 FROM property.rate_config rc WHERE rc.financial_year_id=fy.id AND rc.rating_category_id=cat.id AND rc.rate_charge_id=chg_storm);
    END LOOP;
  END LOOP;
END $$;

-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- ---- Assessments for the sample properties + 7 years of charges -------------
DO $$
DECLARE
  p          record;
  a_id       uuid;
  a_num      text;
  cat_id     uuid;
  cat_code   text;
  land_val   numeric;
  owner_id   uuid;
  fy         record;
  cfg        record;
  amt        numeric;
  min_hit    boolean;
  cats       text[] := ARRAY['RESIDENTIAL','BUSINESS','FARMLAND','RESIDENTIAL','MIXED','RESIDENTIAL'];
  i          int := 0;
BEGIN
  FOR p IN SELECT id, formatted_address FROM property.property WHERE status IS NULL OR status NOT IN ('cancelled') ORDER BY property_number LIMIT 6 LOOP
    -- skip if this property already has an assessment
    IF EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id = p.id) THEN CONTINUE; END IF;

    cat_code := cats[(i % array_length(cats,1)) + 1];
    cat_id   := (SELECT id FROM property.rating_category WHERE code = cat_code);
    land_val := 350000 + (i * 145000);                 -- spread of land values
    owner_id := (SELECT customer_id FROM property.property_role WHERE property_id=p.id AND role='owner' AND is_current ORDER BY is_primary DESC LIMIT 1);
    a_num    := meta.next_sequence_value('RATE_ASSESSMENT_NUMBER');

    INSERT INTO property.rate_assessment (assessment_number, property_id, ratepayer_customer_id, rating_category_id, rating_category, rateable_value, status, effective_date, balance)
    -- effective from the start of the oldest year on file, whenever that is
    VALUES (a_num, p.id, owner_id, cat_id, cat_code, land_val, 'active',
            (SELECT min(start_date) FROM property.financial_year), 0)
    RETURNING id INTO a_id;

    -- raise charges for every configured year
    FOR fy IN SELECT id, code FROM property.financial_year ORDER BY code LOOP
      FOR cfg IN SELECT * FROM property.rate_config WHERE financial_year_id=fy.id AND rating_category_id=cat_id LOOP
        IF cfg.ad_valorem THEN
          amt := round(land_val * cfg.rate_in_dollar + COALESCE(cfg.base_amount,0), 2);
          min_hit := (cfg.minimum_amount IS NOT NULL AND amt < cfg.minimum_amount);
          IF min_hit THEN amt := cfg.minimum_amount; END IF;
        ELSE
          amt := COALESCE(cfg.fixed_amount,0); min_hit := false;
        END IF;

        INSERT INTO property.assessment_charge (assessment_id, financial_year_id, rate_charge_id, rating_category_id, value_used, rate_in_dollar, base_amount, minimum_applied, amount, calc_detail)
        VALUES (a_id, fy.id, cfg.rate_charge_id, cat_id,
                CASE WHEN cfg.ad_valorem THEN land_val ELSE NULL END,
                cfg.rate_in_dollar, cfg.base_amount, min_hit, amt,
                jsonb_build_object('method', CASE WHEN cfg.ad_valorem THEN 'ad_valorem' ELSE 'fixed' END,
                                   'minimum', cfg.minimum_amount, 'fixed', cfg.fixed_amount));
      END LOOP;
    END LOOP;

    -- balance = current-year total (payments/ledger come in a later phase)
    UPDATE property.rate_assessment SET balance = (
      SELECT COALESCE(sum(ac.amount),0) FROM property.assessment_charge ac
       JOIN property.financial_year f ON f.id = ac.financial_year_id AND f.is_current
      WHERE ac.assessment_id = a_id) WHERE id = a_id;

    i := i + 1;
  END LOOP;
END $$;

-- @demo-end
