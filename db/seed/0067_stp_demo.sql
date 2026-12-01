-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0067 — Single Touch Payroll demo data.
-- One payer (employer) STP registration for the demo council, and STP payee
-- identifiers on the employees. ABN / BMS id are clearly-demo placeholders —
-- replace with the council's real ATO-registered values before lodging. TFNs are
-- sensitive: only a test value is seeded, and it is masked in every payload.
-- Idempotent.
-- =============================================================================

INSERT INTO property.stp_payer (payer_name, abn, abn_branch, bms_id, contact_name, contact_email, contact_phone)
SELECT 'Demo Council', '83 914 571 673', '001', 'a1b2c3d4-0000-4000-8000-00000000abcd',
       'Gloria Jean', 'payroll@demo.nsw.gov.au', '02 9000 0000'
WHERE NOT EXISTS (SELECT 1 FROM property.stp_payer);

-- stable payroll id per employment (STP requires a consistent id across events)
UPDATE property.employee SET stp_payroll_id = employee_number WHERE stp_payroll_id IS NULL;

-- a test TFN for the worked example (masked to last 3 digits in payloads)
UPDATE property.employee SET tfn = '123456782' WHERE employee_number = 'E0500' AND tfn IS NULL;
-- @demo-end
