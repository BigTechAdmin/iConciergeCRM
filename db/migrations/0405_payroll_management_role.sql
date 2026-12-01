/* =============================================================================
 * 0405 A READ-ONLY PAYROLL MANAGEMENT LEVEL (WP08.07)
 *
 * The payroll security levels were employee (self-service, their own records),
 * HR (people.edit), payroll (payroll.approve: approving, paying and the bank
 * file) and the administrators. Management needs the fourth: to see the pay
 * runs, the payroll reports and the wages postings in the ledger, and change
 * nothing. Seeded, so a council assigns it on the Users screen. It does not
 * include payroll.approve, so it never reaches the bank file or the bank
 * details report.
 * ========================================================================== */
INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES ('payroll_management', 'Payroll management (read only)',
  'For managers who need to see pay runs, payroll reports and the wages postings in the ledger, and change nothing. No bank file or bank details.',
  ARRAY['people.view','approvals.view','finance.view'], true)
ON CONFLICT (code) DO NOTHING;
