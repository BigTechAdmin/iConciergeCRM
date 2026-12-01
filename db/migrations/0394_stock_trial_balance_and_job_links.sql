/* =============================================================================
 * 0394 STOCK FROM SUPPLIER BILLS, AND JOBS LINKED TO REQUESTS (M15 WP11.01,
 * WP11.02; M16 WP12.01 to WP12.05)
 *
 * INVENTORY ACCOUNTS. A general ledger account can be designated as a stock
 * account (bulk fuel, say) with the item and location it holds. A supplier
 * bill line coded to it becomes a stock receipt of the quantity on the line,
 * at the line's cost, so the store and the ledger move together.
 *
 * JOBS AND REQUESTS. A job can be raised from a customer request, carries the
 * request type and a responsible officer, and can be raised by an external
 * customer action request (CAR) system under its own reference. The request
 * lists its jobs and their cost.
 *
 * FIELD RECORDS. Photographs and notes a crew takes on a job, with where and
 * when they were taken. The photograph itself is an ordinary attachment on
 * the job's file.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.inventory_account_rule (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     uuid NOT NULL UNIQUE REFERENCES property.gl_account(id) ON DELETE CASCADE,
  stock_item_id  uuid NOT NULL REFERENCES property.stock_item(id),
  location_id    uuid NOT NULL REFERENCES property.stock_location(id),
  note           text,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE property.ap_invoice_line ADD COLUMN IF NOT EXISTS quantity numeric;

ALTER TABLE property.job ADD COLUMN IF NOT EXISTS service_request_id uuid REFERENCES property.service_request(id) ON DELETE SET NULL;
ALTER TABLE property.job ADD COLUMN IF NOT EXISTS request_type_id uuid REFERENCES property.sr_request_type(id) ON DELETE SET NULL;
ALTER TABLE property.job ADD COLUMN IF NOT EXISTS responsible_officer text;
ALTER TABLE property.job ADD COLUMN IF NOT EXISTS external_system text;
ALTER TABLE property.job ADD COLUMN IF NOT EXISTS external_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_external_ref ON property.job (external_system, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_job_service_request ON property.job (service_request_id) WHERE service_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS property.job_field_record (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id         uuid NOT NULL REFERENCES property.job(id) ON DELETE CASCADE,
  kind           text NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo', 'note')),
  attachment_id  uuid REFERENCES property.attachment(id) ON DELETE SET NULL,
  caption        text,
  latitude       numeric(9,6),
  longitude      numeric(9,6),
  accuracy_m     numeric(8,1),
  taken_at       timestamptz NOT NULL DEFAULT now(),
  recorded_by    uuid,
  CHECK (latitude IS NULL OR (latitude BETWEEN -90 AND 90)),
  CHECK (longitude IS NULL OR (longitude BETWEEN -180 AND 180))
);
CREATE INDEX IF NOT EXISTS idx_job_field_record ON property.job_field_record (job_id, taken_at DESC);

INSERT INTO platform.record_class_map (register_code, document_type, record_class, disposal_class, security_marking, container_pattern, note)
VALUES ('job', NULL, 'Works job', NULL, 'council', 'Job {ref}',
  'Placeholder, and the disposal class is deliberately empty like every other register. This register is the photographs and documents a crew files on a works job. The council confirms the class.')
ON CONFLICT (register_code) WHERE document_type IS NULL DO NOTHING;

DROP TRIGGER IF EXISTS trg_audit_inventory_account_rule ON property.inventory_account_rule;
CREATE TRIGGER trg_audit_inventory_account_rule AFTER INSERT OR UPDATE OR DELETE ON property.inventory_account_rule FOR EACH ROW EXECUTE FUNCTION audit.log_change();
