/* =============================================================================
 * 0420 THE REQUEST NUMBER, AND STORES AND FUEL, ON THE TIMESHEET LINE
 * (WP12.07, WP12.14)
 *
 * Time, plant and materials are captured once, where the work is recorded. A
 * timesheet line can carry the customer action request (service request) it
 * was for, by number, and a stores or fuel issue can be raised from the line,
 * taking its job, its date and the employee from it, so nobody keys the same
 * job a second time in the store.
 * ========================================================================== */
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS request_number text;
ALTER TABLE property.timesheet_entry ADD COLUMN IF NOT EXISTS service_request_id uuid REFERENCES property.service_request(id) ON DELETE SET NULL;
ALTER TABLE property.stock_issue ADD COLUMN IF NOT EXISTS timesheet_entry_id uuid REFERENCES property.timesheet_entry(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_stock_issue_ts_entry ON property.stock_issue (timesheet_entry_id) WHERE timesheet_entry_id IS NOT NULL;
