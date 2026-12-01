/* =============================================================================
 * 0453 A RESIDENT'S PENSIONER CONCESSION CLAIM
 *
 * The resident app asked "I am a Pensioner" with a tick and nothing else, and
 * the tick saved nothing: the server has refused it since the rating concession
 * stopped being something a resident could switch on for themselves. So a
 * resident who ticked it believed they had applied, and nobody at the council
 * ever knew. Gloria Jean, 4 November 2026: we ask for the pensioner status
 * "but we don't include a field where they can enter their concession card
 * details".
 *
 * A claim is what the resident gives the council to check: which card, its
 * number, the name on it, when it expires, which of their properties it is for,
 * and their declaration that it is true. Staff approve or decline it. Approving
 * is what sets the customer's pensioner flag, exactly as before: staff set it,
 * on evidence.
 *
 * One open claim per resident. card_number and holder_name may be NULL only
 * because erasure removes them; the service requires both on every new claim.
 * ===========================================================================*/
CREATE TABLE IF NOT EXISTS property.concession_claim (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid REFERENCES property.customer(id) ON DELETE CASCADE,
  property_id    uuid REFERENCES property.property(id) ON DELETE SET NULL,
  card_type      text NOT NULL CHECK (card_type IN ('pensioner_concession', 'dva_gold')),
  card_number    text,
  holder_name    text,
  card_expiry    date,
  declared       boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'declined', 'withdrawn')),
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  decided_by     uuid,
  decision_note  text,
  CONSTRAINT concession_claim_declared_chk CHECK (declared OR card_number IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS concession_claim_one_open
  ON property.concession_claim (customer_id) WHERE status = 'submitted';
CREATE INDEX IF NOT EXISTS concession_claim_queue
  ON property.concession_claim (status, submitted_at);
