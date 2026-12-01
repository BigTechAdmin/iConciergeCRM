/* =============================================================================
 * 0440 A ONE-TIME LINK TO SET A RESIDENT APP PASSWORD
 *
 * Generate Password on the customer record showed a temporary password to the
 * officer, once, in a message that disappeared by itself after six seconds, and
 * logged on the resident's timeline that an email had been sent when nothing
 * had been. A council officer reported exactly that: the resident never got an
 * email, and the password was gone before it could be read out.
 *
 * The officer can now email the resident a link instead. Opening it lets the
 * resident choose their own password, so no password is ever written into an
 * email or seen by anybody but the resident.
 *
 *  portal_password_link  one link: the account it is for, a SHA-256 of the
 *                        token (the token itself is never stored), when it
 *                        stops working, when it was used, who sent it and where
 *
 * WHY SHA-256 AND NOT BCRYPT, when the email confirmation codes next door are
 * bcrypt: a six-digit code is guessable, so it needs a slow hash; this token is
 * 32 random bytes, which no hash speed makes guessable, and it has to be FOUND
 * from the link alone, with no account to start from. A slow hash cannot be
 * looked up; a SHA-256 of a 256-bit secret can, and loses nothing.
 *
 * No audit trigger, like the other tables that hold a credential: an audit row
 * would be a permanent copy of the thing being protected. The exit export
 * leaves `token_hash` out by its credential rule.
 * ========================================================================== */
CREATE TABLE IF NOT EXISTS property.portal_password_link (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES property.portal_account(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  -- The address the link was emailed to, so "where did it go" has an answer
  -- after the account's address changes.
  sent_to     citext NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  -- Set when a newer link, a staff reset or an erasure replaced this one before
  -- it was used, so the history says why an unused link stopped working.
  voided_at   timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_password_link_account
  ON property.portal_password_link (account_id) WHERE used_at IS NULL AND voided_at IS NULL;

-- The three new things a resident's security history can say. The list is a
-- CHECK so a typo in an event name fails loudly rather than writing a row no
-- screen knows how to describe.
ALTER TABLE property.portal_account_event DROP CONSTRAINT IF EXISTS portal_account_event_kind_chk;
ALTER TABLE property.portal_account_event ADD CONSTRAINT portal_account_event_kind_chk CHECK (event = ANY (ARRAY[
  'sign_in', 'sign_in_failed', 'locked', 'sign_out', 'password_changed',
  'email_verify_sent', 'email_verified', 'email_changed',
  'mfa_enabled', 'mfa_disabled', 'mfa_failed', 'mfa_recovery_used', 'mfa_reset_by_staff',
  'stepped_up', 'step_up_failed',
  'password_reset_by_staff', 'password_link_sent', 'password_set_by_link']));
