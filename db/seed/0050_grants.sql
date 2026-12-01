-- @demo-begin   demonstration data — stripped by `node run.js seed --clean` (see "SEED PROFILES" in db/run.js)
-- (whole file)
-- =============================================================================
-- 0050_grants.sql — a couple of representative grants so the register is
-- demonstrable (register only; money movements are recorded via the API so they
-- post to the ledger). Idempotent.
-- =============================================================================

INSERT INTO property.grant_award (reference, title, funder, program, grant_type, agreement_reference, amount, purpose, conditions, start_date, end_date, fund, status)
SELECT v.reference, v.title, v.funder, v.program, v.gtype, v.agr, v.amount, v.purpose, v.conditions, v.sd::date, v.ed::date, v.fund, 'active'
FROM (VALUES
  ('GR00001', 'Local Roads & Community Infrastructure', 'Australian Government', 'LRCI Phase 4', 'capital', 'LRCI-4-2025-118', 1250000, 'Renewal of local roads and footpaths', 'Funds must be spent by 30 June 2027; quarterly progress reports required.', '2025-07-01', '2027-06-30', 'general'),
  ('GR00002', 'Get NSW Active — Shared Path', 'Transport for NSW', 'Get NSW Active 2025-26', 'capital', 'GNA-2025-441', 600000, 'Construction of a shared pedestrian/cycle path', 'Matched 50/50 by council; acquittal by 31 Dec 2026.', '2025-09-01', '2026-12-31', 'general'),
  ('GR00003', 'Financial Assistance Grant (general purpose)', 'NSW Local Government Grants Commission', 'FAG 2025-26', 'operating', 'FAG-2025', 3400000, 'General purpose untied operating grant', 'Untied.', '2025-07-01', '2026-06-30', 'general')
) AS v(reference, title, funder, program, gtype, agr, amount, purpose, conditions, sd, ed, fund)
WHERE NOT EXISTS (SELECT 1 FROM property.grant_award g WHERE g.reference = v.reference);

UPDATE meta.sequence_generator SET next_value = GREATEST(next_value, 4) WHERE code = 'GRANT_NUMBER';
-- @demo-end
