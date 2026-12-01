-- =============================================================================
-- 0367  SETTLEMENT STATEMENTS WORDED FOR THE COUNCIL'S STATE
--
-- Requirements list v0.1, Release 2, M06 WP01.17: the settlement wording and
-- the layout of the response to a settlement agent's orders and requisitions,
-- selected by the council's jurisdiction.
--
-- A Western Australian council answers a settlement agent's orders and
-- requisitions: the rates and charges on the land, the emergency services
-- levy, rates deferred by a pensioner that fall due on sale, interest, the
-- apportionment, and orders recorded against the land. A New South Wales
-- council's statement sits beside its section 603 certificate. The layout is
-- chosen from platform.council.jurisdiction.
--
-- The paragraphs are the council's to word. They are seeded as proposals and
-- marked unconfirmed; until somebody with rates configuration confirms them,
-- the printed statement says the wording is a draft.
-- =============================================================================
CREATE TABLE IF NOT EXISTS property.settlement_wording (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jurisdiction  text NOT NULL,
  section_key   text NOT NULL,
  sort_order    int NOT NULL DEFAULT 0,
  heading       text NOT NULL,
  body          text NOT NULL,
  confirmed     boolean NOT NULL DEFAULT false,
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_settlement_wording UNIQUE (jurisdiction, section_key)
);

INSERT INTO property.settlement_wording (jurisdiction, section_key, sort_order, heading, body) VALUES
  ('WA', 'intro', 10, 'Response to orders and requisitions',
   'This response is given to the settlement agent for the sale of the land described below. It is taken from the council''s rate record on the date of issue.'),
  ('WA', 'rates', 20, 'Rates and service charges',
   'Rates and service charges are imposed under the Local Government Act 1995 and, until they are paid, are a charge on the land. The amount owing on the account at settlement is payable to the council in full.'),
  ('WA', 'esl', 30, 'Emergency services levy',
   'The emergency services levy is imposed under the Fire and Emergency Services Act 1998 and is collected by the council with its rates.'),
  ('WA', 'deferred', 40, 'Deferred rates',
   'Rates deferred under the Rates and Charges (Rebates and Deferments) Act 1992 become payable when the land is sold or the entitlement ends, and are to be paid at settlement.'),
  ('WA', 'interest', 50, 'Interest and instalment charges',
   'Interest on overdue rates accrues daily at the rate the council set for the year. Where the ratepayer chose to pay by instalments, instalment interest and an administration fee apply to the later instalments.'),
  ('WA', 'apportionment', 60, 'Apportionment at settlement',
   'The adjustment shown is a guide for settlement between vendor and purchaser. It does not change what is payable to the council, which remains the full amount owing on the account.'),
  ('WA', 'orders', 70, 'Orders and notices',
   'Orders and notices recorded against the land that have not been complied with are listed below. Requisitions about building, planning and health approvals are answered by those areas of the council.'),
  ('WA', 'validity', 80, 'Validity',
   'The figures are correct on the date of issue. Please confirm the amount owing with the council on the business day before settlement.'),
  ('NSW', 'intro', 10, 'Settlement statement',
   'This statement is a guide to the settlement adjustment for the land described below. A certificate as to rates and charges outstanding is issued under section 603 of the Local Government Act 1993 on application.'),
  ('NSW', 'rates', 20, 'Rates and charges',
   'Rates and charges are levied under the Local Government Act 1993 and, until they are paid, are a charge on the land.'),
  ('NSW', 'interest', 50, 'Interest',
   'Interest on overdue rates and charges accrues daily at the rate the council set for the year, which does not exceed the maximum the Minister specifies.'),
  ('NSW', 'apportionment', 60, 'Apportionment at settlement',
   'The adjustment shown is a guide for settlement between vendor and purchaser. It does not change what is payable to the council, which remains the full amount owing on the account.'),
  ('NSW', 'orders', 70, 'Orders and notices',
   'Orders and notices recorded against the land that have not been complied with are listed below.'),
  ('NSW', 'validity', 80, 'Validity',
   'The figures are correct on the date of issue. Please confirm the amount owing with the council on the business day before settlement.')
ON CONFLICT (jurisdiction, section_key) DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_settlement_wording ON property.settlement_wording;
CREATE TRIGGER trg_audit_settlement_wording AFTER INSERT OR UPDATE OR DELETE ON property.settlement_wording FOR EACH ROW EXECUTE FUNCTION audit.log_change();
