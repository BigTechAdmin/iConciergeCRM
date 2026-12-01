-- =============================================================================
-- 0298 — the tables that move money get an audit trail.
--
-- ---- WHAT WAS MISSING -------------------------------------------------------
-- Sixty-five tables in this product carried `audit.log_change()` before this
-- migration, and the choice of which was made module by module as each one
-- shipped. The property register, the rates ledger, the customer, the security
-- model and the governance record all have one. The GENERAL LEDGER did not.
-- Neither did accounts receivable, accounts payable, procurement, the payment
-- gateway record, or the service request.
--
-- That was not a judgement somebody made and wrote down. Migrations 0047, 0057,
-- 0058, 0059, 0060, 0072, 0079 and 0108 do not contain the word "audit" at all:
-- the finance and procurement tables were never considered, which is a different
-- and worse thing than being deliberately excluded. The result was that a
-- council could not ask who changed a creditor's bank account, who edited a
-- purchase order after it was approved, who altered an invoice's amount, or who
-- deleted a posted journal line. Every one of those is a question an auditor
-- asks first, and in a financial system it is the question the system exists to
-- answer.
--
-- Something was recorded for SOME of this. `ar_transaction` and `ap_transaction`
-- are append-only sub-ledgers, and `sr_status_history` records every status
-- change on a request. Those say what the balance did. They do not say that
-- somebody opened the creditor and retyped the BSB.
--
-- ---- WHY THESE ARE WRITTEN OUT ONE BY ONE -----------------------------------
-- A `DO $$ … EXECUTE format('CREATE TRIGGER … ON property.%I …') $$` loop is
-- shorter, and ten migrations in this product use one. It is the wrong shape
-- here. db/attributiontest.js reads the migrations with a regular expression to
-- work out which tables are audited, and then refuses to let the number of
-- writes that reach an audited table WITHOUT an acting user grow. A trigger
-- created inside a format() string is invisible to it, so fifty-eight tables are
-- already outside that protection without anybody deciding they should be. The
-- whole value of these forty triggers is that a change has a name on it, so they
-- are written where the thing that checks for the name can see them.
--
-- ---- THE THREE WITH A REDACTION ---------------------------------------------
-- On the same terms platform.app_user's password hash has carried one since
-- 0188: the column's name stays in `changed_keys` so the change is visible, and
-- the value is replaced by "[redacted]" so the trail is not a permanent second
-- copy of the thing being protected.
--
--   * property.ap_creditor.bank_account — a creditor's full account number,
--     which LGERP does store, because a council pays its suppliers by EFT and an
--     ABA file needs it. One copy of it is a necessity. A copy in every audit
--     row, kept for seven years, is not.
--   * property.payment_gateway.config — the gateway endpoint and username, and
--     whatever a council puts beside them. The same argument as
--     platform.council.settings, redacted since 0200.
--   * property.payment_transaction.auth_code — the card authorisation code.
--     `card_last4` is deliberately NOT redacted: four digits are what a receipt
--     prints and what a refund is matched on.
--
-- ---- WHAT IS AUDITED THAT LOOKS EXPENSIVE AND IS NOT ------------------------
-- `property.gl_entry`, the ledger line itself. This product posts a SUMMARISED
-- journal per fund, so a levy run over forty thousand assessments writes six
-- journal lines and not forty thousand. The line that moves an account is the
-- thing an auditor reads, so it gets a trail.
--
-- ---- WHAT IS NOT PROMOTED, AND WHY ------------------------------------------
-- None of these is ENABLE ALWAYS, so a cutover loader using the fast path writes
-- migrated invoices and opening balances without them. That is the rule 0198 set
-- and the reasoning holds unchanged: an audit row for a hundred thousand
-- migrated invoices is a copy of the file the council handed over, not a record
-- of anybody's decision, and the loader reports what it loaded. A change made
-- afterwards, by an officer, through a screen, is what this is for.
-- =============================================================================

/* ---------------------------------------------------------------------------
 * 1. The general ledger. The accounts, the rules that post to them, the periods
 *    that may be written to, the budget, and the journals themselves.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_gl_account ON property.gl_account;
CREATE TRIGGER trg_audit_gl_account AFTER INSERT OR UPDATE OR DELETE ON property.gl_account
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_posting_rule ON property.gl_posting_rule;
CREATE TRIGGER trg_audit_gl_posting_rule AFTER INSERT OR UPDATE OR DELETE ON property.gl_posting_rule
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_period ON property.gl_period;
CREATE TRIGGER trg_audit_gl_period AFTER INSERT OR UPDATE OR DELETE ON property.gl_period
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_budget ON property.gl_budget;
CREATE TRIGGER trg_audit_gl_budget AFTER INSERT OR UPDATE OR DELETE ON property.gl_budget
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_cost_centre ON property.gl_cost_centre;
CREATE TRIGGER trg_audit_gl_cost_centre AFTER INSERT OR UPDATE OR DELETE ON property.gl_cost_centre
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_standing_journal ON property.gl_standing_journal;
CREATE TRIGGER trg_audit_gl_standing_journal AFTER INSERT OR UPDATE OR DELETE ON property.gl_standing_journal
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_commitment ON property.gl_commitment;
CREATE TRIGGER trg_audit_gl_commitment AFTER INSERT OR UPDATE OR DELETE ON property.gl_commitment
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_journal ON property.gl_journal;
CREATE TRIGGER trg_audit_gl_journal AFTER INSERT OR UPDATE OR DELETE ON property.gl_journal
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_gl_entry ON property.gl_entry;
CREATE TRIGGER trg_audit_gl_entry AFTER INSERT OR UPDATE OR DELETE ON property.gl_entry
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 2. Accounts receivable. Who owes the council, what for, and what was done
 *    about it when they did not pay.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_ar_debtor ON property.ar_debtor;
CREATE TRIGGER trg_audit_ar_debtor AFTER INSERT OR UPDATE OR DELETE ON property.ar_debtor
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_debtor_category ON property.ar_debtor_category;
CREATE TRIGGER trg_audit_ar_debtor_category AFTER INSERT OR UPDATE OR DELETE ON property.ar_debtor_category
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_invoice ON property.ar_invoice;
CREATE TRIGGER trg_audit_ar_invoice AFTER INSERT OR UPDATE OR DELETE ON property.ar_invoice
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_invoice_line ON property.ar_invoice_line;
CREATE TRIGGER trg_audit_ar_invoice_line AFTER INSERT OR UPDATE OR DELETE ON property.ar_invoice_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_standing_invoice ON property.ar_standing_invoice;
CREATE TRIGGER trg_audit_ar_standing_invoice AFTER INSERT OR UPDATE OR DELETE ON property.ar_standing_invoice
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_transaction ON property.ar_transaction;
CREATE TRIGGER trg_audit_ar_transaction AFTER INSERT OR UPDATE OR DELETE ON property.ar_transaction
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_allocation ON property.ar_allocation;
CREATE TRIGGER trg_audit_ar_allocation AFTER INSERT OR UPDATE OR DELETE ON property.ar_allocation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_dunning_run ON property.ar_dunning_run;
CREATE TRIGGER trg_audit_ar_dunning_run AFTER INSERT OR UPDATE OR DELETE ON property.ar_dunning_run
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ar_dunning_action ON property.ar_dunning_action;
CREATE TRIGGER trg_audit_ar_dunning_action AFTER INSERT OR UPDATE OR DELETE ON property.ar_dunning_action
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 3. Accounts payable. Who the council owes, and what it paid them.
 *    ap_creditor carries the redaction described in the header.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_ap_creditor ON property.ap_creditor;
CREATE TRIGGER trg_audit_ap_creditor AFTER INSERT OR UPDATE OR DELETE ON property.ap_creditor
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'bank_account');

DROP TRIGGER IF EXISTS trg_audit_ap_creditor_category ON property.ap_creditor_category;
CREATE TRIGGER trg_audit_ap_creditor_category AFTER INSERT OR UPDATE OR DELETE ON property.ap_creditor_category
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ap_invoice ON property.ap_invoice;
CREATE TRIGGER trg_audit_ap_invoice AFTER INSERT OR UPDATE OR DELETE ON property.ap_invoice
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ap_invoice_line ON property.ap_invoice_line;
CREATE TRIGGER trg_audit_ap_invoice_line AFTER INSERT OR UPDATE OR DELETE ON property.ap_invoice_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ap_payment ON property.ap_payment;
CREATE TRIGGER trg_audit_ap_payment AFTER INSERT OR UPDATE OR DELETE ON property.ap_payment
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ap_transaction ON property.ap_transaction;
CREATE TRIGGER trg_audit_ap_transaction AFTER INSERT OR UPDATE OR DELETE ON property.ap_transaction
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_ap_allocation ON property.ap_allocation;
CREATE TRIGGER trg_audit_ap_allocation AFTER INSERT OR UPDATE OR DELETE ON property.ap_allocation
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 4. Procurement. The commitment, from the requisition to the contract.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_purchase_requisition ON property.purchase_requisition;
CREATE TRIGGER trg_audit_purchase_requisition AFTER INSERT OR UPDATE OR DELETE ON property.purchase_requisition
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_purchase_requisition_line ON property.purchase_requisition_line;
CREATE TRIGGER trg_audit_purchase_requisition_line AFTER INSERT OR UPDATE OR DELETE ON property.purchase_requisition_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_purchase_order ON property.purchase_order;
CREATE TRIGGER trg_audit_purchase_order AFTER INSERT OR UPDATE OR DELETE ON property.purchase_order
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_purchase_order_line ON property.purchase_order_line;
CREATE TRIGGER trg_audit_purchase_order_line AFTER INSERT OR UPDATE OR DELETE ON property.purchase_order_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_goods_receipt ON property.goods_receipt;
CREATE TRIGGER trg_audit_goods_receipt AFTER INSERT OR UPDATE OR DELETE ON property.goods_receipt
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_goods_receipt_line ON property.goods_receipt_line;
CREATE TRIGGER trg_audit_goods_receipt_line AFTER INSERT OR UPDATE OR DELETE ON property.goods_receipt_line
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_procurement_settings ON property.procurement_settings;
CREATE TRIGGER trg_audit_procurement_settings AFTER INSERT OR UPDATE OR DELETE ON property.procurement_settings
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_procurement_contract ON property.procurement_contract;
CREATE TRIGGER trg_audit_procurement_contract AFTER INSERT OR UPDATE OR DELETE ON property.procurement_contract
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_procurement_tender ON property.procurement_tender;
CREATE TRIGGER trg_audit_procurement_tender AFTER INSERT OR UPDATE OR DELETE ON property.procurement_tender
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

DROP TRIGGER IF EXISTS trg_audit_procurement_tender_response ON property.procurement_tender_response;
CREATE TRIGGER trg_audit_procurement_tender_response AFTER INSERT OR UPDATE OR DELETE ON property.procurement_tender_response
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

/* ---------------------------------------------------------------------------
 * 5. Taking money. The gateway record and the card transaction, both with a
 *    redaction, for the reasons in the header.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_payment_gateway ON property.payment_gateway;
CREATE TRIGGER trg_audit_payment_gateway AFTER INSERT OR UPDATE OR DELETE ON property.payment_gateway
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'config');

DROP TRIGGER IF EXISTS trg_audit_payment_transaction ON property.payment_transaction;
CREATE TRIGGER trg_audit_payment_transaction AFTER INSERT OR UPDATE OR DELETE ON property.payment_transaction
  FOR EACH ROW EXECUTE FUNCTION audit.log_change_ex('id', 'auth_code');

/* ---------------------------------------------------------------------------
 * 6. A request from a resident. sr_status_history records the status moving;
 *    this records the request itself being edited — its description, where it
 *    is, who it is assigned to and when it is due.
 * ------------------------------------------------------------------------- */
DROP TRIGGER IF EXISTS trg_audit_service_request ON property.service_request;
CREATE TRIGGER trg_audit_service_request AFTER INSERT OR UPDATE OR DELETE ON property.service_request
  FOR EACH ROW EXECUTE FUNCTION audit.log_change();

COMMENT ON FUNCTION audit.log_change_ex() IS
  'Audit trigger with composite keys and per-column redaction. TG_ARGV[0] is the comma-separated '
  'key columns, TG_ARGV[1] the columns whose values are replaced by [redacted] while staying named '
  'in changed_keys. Used for credentials (platform.app_user), secrets (platform.council.settings, '
  'property.payment_gateway.config), bank account numbers (property.ap_creditor.bank_account) and '
  'card authorisation codes (property.payment_transaction.auth_code).';
