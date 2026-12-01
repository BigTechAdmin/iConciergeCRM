-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0038_procurement.sql  —  demo procurement chain.
--
-- A submitted requisition and one approved purchase order with open commitments,
-- so the dashboard, PO register and budget-availability screens show real
-- figures out of the box. Idempotent (seeds once, keyed by "no PO exists").
-- =============================================================================

DO $$
DECLARE
  fy uuid; cr uuid; acc_roads uuid; acc_park uuid; cc_env uuid; cc_parks uuid;
  reqid uuid; poid uuid; l1 uuid; l2 uuid; cm1 uuid; cm2 uuid; ponum text; reqnum text;
BEGIN
  IF EXISTS (SELECT 1 FROM property.purchase_order) THEN RETURN; END IF;
  SELECT id INTO fy FROM property.financial_year WHERE is_current LIMIT 1;
  SELECT id INTO cr FROM property.ap_creditor WHERE creditor_number='CR100003' LIMIT 1;   -- Barunga Civil Contractors
  IF cr IS NULL THEN SELECT id INTO cr FROM property.ap_creditor ORDER BY creditor_number LIMIT 1; END IF;
  -- Use Roads & Bridges + Parks for the demo (leaving 5400 Materials free for
  -- the finance self-test's own commitment example).
  SELECT id INTO acc_roads FROM property.gl_account WHERE code='5810';   -- Roads & Bridges
  SELECT id INTO acc_park  FROM property.gl_account WHERE code='5820';   -- Parks & Recreation
  SELECT id INTO cc_env   FROM property.gl_cost_centre g WHERE COALESCE(to_jsonb(g)->>'legacy_code', g.code)='ENV' LIMIT 1;
  SELECT id INTO cc_parks FROM property.gl_cost_centre g WHERE COALESCE(to_jsonb(g)->>'legacy_code', g.code)='ENV' LIMIT 1;

  -- Give the two accounts a budget so "available" is meaningful (only if none set).
  INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount)
    SELECT acc_roads, fy, NULL, 500000 WHERE NOT EXISTS (SELECT 1 FROM property.gl_budget WHERE account_id=acc_roads AND financial_year_id=fy AND period_no IS NULL);
  INSERT INTO property.gl_budget (account_id, financial_year_id, period_no, amount)
    SELECT acc_park, fy, NULL, 250000 WHERE NOT EXISTS (SELECT 1 FROM property.gl_budget WHERE account_id=acc_park AND financial_year_id=fy AND period_no IS NULL);

  -- --- A submitted requisition -----------------------------------------------
  reqnum := meta.next_sequence_value('REQUISITION_NUMBER');
  INSERT INTO property.purchase_requisition (req_number, title, requested_name, cost_centre_id, department, status, required_date, justification, suggested_creditor_id, estimated_total)
    VALUES (reqnum, 'Playground safety matting — Beardy St reserve', 'Gloria Jean', cc_parks, 'Parks & Recreation', 'submitted', current_date + 21,
            'Replace worn softfall matting to meet AS 4685 before summer.', cr, 6600)
    RETURNING id INTO reqid;
  INSERT INTO property.purchase_requisition_line (requisition_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total)
    VALUES (reqid, 1, 'Rubber softfall matting (50mm)', 40, 'm2', 150, acc_park, cc_parks, true, 6000);

  -- --- An approved purchase order with open commitments ----------------------
  ponum := meta.next_sequence_value('PURCHASE_ORDER_NUMBER');
  INSERT INTO property.purchase_order (po_number, creditor_id, order_date, required_date, financial_year_id, status, delivery_to, terms_days, subtotal, gst, total, first_approved_by, first_approved_at, notes)
    VALUES (ponum, cr, current_date - 7, current_date + 14, fy, 'sent', 'Council Works Depot, Armidale', 30, 12000, 1200, 13200,
            (SELECT id FROM platform.app_user WHERE username='gloria' LIMIT 1), now() - interval '6 days', 'Road base + line marking for Rusden St works.')
    RETURNING id INTO poid;
  INSERT INTO property.purchase_order_line (po_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total)
    VALUES (poid, 1, 'DGB20 road base', 100, 't', 40, acc_roads, cc_env, true, 4000) RETURNING id INTO l1;
  INSERT INTO property.purchase_order_line (po_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id, taxable, line_total)
    VALUES (poid, 2, 'Line marking (thermoplastic)', 1, 'job', 8000, acc_roads, cc_env, true, 8000) RETURNING id INTO l2;

  INSERT INTO property.gl_commitment (reference, account_id, financial_year_id, description, amount, original_amount, purchase_order_id, purchase_order_line_id, status)
    VALUES (ponum, acc_roads, fy, 'PO '||ponum||' — DGB20 road base', 4000, 4000, poid, l1, 'open') RETURNING id INTO cm1;
  INSERT INTO property.gl_commitment (reference, account_id, financial_year_id, description, amount, original_amount, purchase_order_id, purchase_order_line_id, status)
    VALUES (ponum, acc_roads, fy, 'PO '||ponum||' — Line marking', 8000, 8000, poid, l2, 'open') RETURNING id INTO cm2;
  UPDATE property.purchase_order_line SET commitment_id=cm1 WHERE id=l1;
  UPDATE property.purchase_order_line SET commitment_id=cm2 WHERE id=l2;
END $$;
-- @demo-end
