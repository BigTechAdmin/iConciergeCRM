-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0023_rates_pensioner_demo.sql  —  a demo pensioner, so the rebate engine and
-- the pensioner subsidy claim have real data to show.
--
-- Grants the NSW Pensioner Concession to assessment 10000003 and applies it to
-- that assessment's current-year rebate-eligible charges, faithfully mirroring
-- RatesService.applyRebateForYear (percentage/flat/combination, capped, split
-- into the government-funded and council-funded portions and distributed
-- proportionally across the eligible lines). Idempotent.
-- =============================================================================

DO $$
DECLARE
  v_asmt   uuid;
  v_year   uuid;
  v_reb    property.rate_rebate%ROWTYPE;
  v_gross  numeric := 0;
  v_total  numeric := 0;
  v_gov_share numeric;
  v_remaining numeric;
  v_share  numeric;
  v_gov    numeric;
  v_council numeric;
  v_n      int;
  v_i      int := 0;
  rec      record;
BEGIN
  SELECT id INTO v_asmt FROM property.rate_assessment WHERE assessment_number='10000003';
  SELECT id INTO v_year FROM property.financial_year WHERE is_current LIMIT 1;
  SELECT * INTO v_reb FROM property.rate_rebate WHERE rebate_type='pensioner' AND is_active LIMIT 1;
  IF v_asmt IS NULL OR v_year IS NULL OR v_reb.id IS NULL THEN
    RAISE NOTICE 'demo pensioner: prerequisites missing, skipping'; RETURN;
  END IF;

  -- grant the rebate
  UPDATE property.rate_assessment SET rebate_id = v_reb.id WHERE id = v_asmt;

  -- Ensure the assessment's current-year charges carry the rebate-eligible flag
  -- from the rate configuration (on a fresh install the sample charges may have
  -- been raised before the rebate config existed, so mirror what a levy does).
  UPDATE property.assessment_charge ac
     SET rebate_eligible = true
    FROM property.rate_config rc
   WHERE ac.assessment_id = v_asmt AND ac.financial_year_id = v_year
     AND rc.financial_year_id = ac.financial_year_id
     AND rc.rating_category_id = ac.rating_category_id
     AND rc.rate_charge_id = ac.rate_charge_id
     AND rc.rating_zone_id IS NULL
     AND rc.rebate_eligible = true;

  -- clear any prior rebate amounts for the year, then compute the eligible gross
  UPDATE property.assessment_charge SET rebate_amount=0, rebate_gov=0, rebate_council=0
   WHERE assessment_id=v_asmt AND financial_year_id=v_year;
  SELECT COALESCE(sum(amount),0) INTO v_gross FROM property.assessment_charge
   WHERE assessment_id=v_asmt AND financial_year_id=v_year AND rebate_eligible=true AND amount>0;
  IF v_gross <= 0 THEN RAISE NOTICE 'demo pensioner: no eligible charges'; RETURN; END IF;

  -- total rebate (mirror the engine): percentage / flat / combination, then cap
  IF v_reb.calc_basis = 'flat' THEN
    v_total := COALESCE(v_reb.flat_amount,0);
  ELSIF v_reb.calc_basis = 'combination' THEN
    v_total := COALESCE(v_reb.flat_amount,0) + v_gross * COALESCE(v_reb.percent,0)/100;
  ELSE
    v_total := v_gross * COALESCE(v_reb.percent,0)/100;
  END IF;
  IF v_reb.max_amount IS NOT NULL THEN v_total := LEAST(v_total, v_reb.max_amount); END IF;
  v_total := round(LEAST(v_total, v_gross)::numeric, 2);
  IF v_total <= 0 THEN RETURN; END IF;

  v_gov_share := COALESCE(v_reb.government_share_percent,0)/100;
  v_remaining := v_total;
  SELECT count(*) INTO v_n FROM property.assessment_charge
   WHERE assessment_id=v_asmt AND financial_year_id=v_year AND rebate_eligible=true AND amount>0;

  FOR rec IN SELECT id, amount FROM property.assessment_charge
             WHERE assessment_id=v_asmt AND financial_year_id=v_year AND rebate_eligible=true AND amount>0
             ORDER BY id LOOP
    v_i := v_i + 1;
    IF v_i = v_n THEN v_share := v_remaining; ELSE v_share := round((v_total * (rec.amount / v_gross))::numeric, 2); END IF;
    v_remaining := round((v_remaining - v_share)::numeric, 2);
    v_gov := round((v_share * v_gov_share)::numeric, 2);
    v_council := round((v_share - v_gov)::numeric, 2);
    UPDATE property.assessment_charge SET rebate_amount=v_share, rebate_gov=v_gov, rebate_council=v_council WHERE id=rec.id;
  END LOOP;

  -- recompute the assessment balance = current-year net + arrears + ledger
  UPDATE property.rate_assessment ra SET balance =
     COALESCE((SELECT sum(ac.amount - ac.rebate_amount) FROM property.assessment_charge ac
                 JOIN property.financial_year f ON f.id=ac.financial_year_id AND f.is_current
                WHERE ac.assessment_id=ra.id),0)
   + COALESCE((SELECT sum(aa.amount) FROM property.assessment_arrears aa WHERE aa.assessment_id=ra.id),0)
   + COALESCE((SELECT sum(t.amount) FROM property.assessment_transaction t WHERE t.assessment_id=ra.id),0)
   WHERE ra.id = v_asmt;

  RAISE NOTICE 'demo pensioner: applied % rebate to 10000003', v_total;
END $$;
-- @demo-end
