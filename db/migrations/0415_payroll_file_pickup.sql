/* =============================================================================
 * 0415 THE EMPLOYEE FILE PICKED UP ON A SCHEDULE (WF-A6)
 *
 * The external payroll's employee file (pay group, ordinary hours, base rate)
 * was loaded by hand. It is now also picked up from a folder the payroll
 * system writes it to: the folder is named by the administrator in the server
 * environment (PAYROLL_PICKUP_DIR), never on a screen, and each file is read
 * once, by the hash of its bytes, and moved to a "processed" folder beside it.
 * ========================================================================== */
ALTER TABLE property.external_payroll_import ADD COLUMN IF NOT EXISTS source_file text;
ALTER TABLE property.external_payroll_import ADD COLUMN IF NOT EXISTS file_sha text;
ALTER TABLE property.external_payroll_import ADD COLUMN IF NOT EXISTS picked_up boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_external_payroll_import_sha ON property.external_payroll_import (file_sha) WHERE file_sha IS NOT NULL;
