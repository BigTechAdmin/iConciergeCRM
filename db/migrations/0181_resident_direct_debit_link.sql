-- =============================================================================
-- 0181_resident_direct_debit_link.sql — join the resident's direct-debit request
-- to the rates direct-debit run, with a staff verification step in between.
--
-- The defect this closes. A resident setting up a direct debit in the app wrote a
-- row to property.customer_direct_debit. The rates direct-debit run
-- (RatesService.directDebitRun / directDebitAbaFile) reads
-- property.payment_arrangement. Nothing joined the two. So the resident got a
-- confirmation, the council got a record nobody looked at, no money was ever
-- debited, and "Cancel my direct debit" in the app cancelled something that had
-- never been debiting in the first place. Both halves of that are bad: rates
-- quietly not collected, and a ratepayer told an instruction was in place when
-- it wasn't.
--
-- Why a 'pending' status rather than just creating an active arrangement. An
-- arrangement in ('active','defaulted') is picked up by the next direct-debit run
-- and lands in the ABA file the council sends to its bank. That must never happen
-- on an unverified web form: the BSB and account are typed by a member of the
-- public, the account may not be theirs, and a wrong debit is money taken from a
-- stranger. So a resident request creates a PENDING arrangement — visible to
-- staff, excluded from every run — which a rates officer activates once the
-- details are verified. Staff-created arrangements are unaffected and still start
-- active, because a person at the counter has already checked them.
--
-- Idempotent and council-agnostic, like every migration here.
-- =============================================================================

-- --- 'pending' as a first-class arrangement status ---------------------------
-- The CHECK is replaced rather than added to; ALTER ... DROP CONSTRAINT IF EXISTS
-- keeps this safe to run on a database that already has the new form.
ALTER TABLE property.payment_arrangement DROP CONSTRAINT IF EXISTS arrangement_status_chk;
ALTER TABLE property.payment_arrangement
  ADD CONSTRAINT arrangement_status_chk
  CHECK (status IN ('pending','active','completed','defaulted','cancelled'));

-- Where the arrangement came from, so staff can tell a counter agreement from a
-- request typed into the app — and so the pending queue can be filtered to the
-- ones that actually need verifying.
ALTER TABLE property.payment_arrangement
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'staff';
ALTER TABLE property.payment_arrangement DROP CONSTRAINT IF EXISTS arrangement_source_chk;
ALTER TABLE property.payment_arrangement
  ADD CONSTRAINT arrangement_source_chk CHECK (source IN ('staff','resident'));

-- The pending queue is read on every rates dashboard load; keep it cheap.
CREATE INDEX IF NOT EXISTS idx_arrangement_pending
  ON property.payment_arrangement (status, source) WHERE status = 'pending';

-- --- The link itself ----------------------------------------------------------
-- The mandate the resident set up (customer_direct_debit) and the schedule that
-- actually debits (payment_arrangement) are now the same thing seen from two
-- sides. ON DELETE SET NULL, not CASCADE: deleting a mandate must never silently
-- delete a schedule that has payments posted against it.
ALTER TABLE property.customer_direct_debit
  ADD COLUMN IF NOT EXISTS arrangement_id uuid
  REFERENCES property.payment_arrangement(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_customer_dd_arrangement
  ON property.customer_direct_debit (arrangement_id);
