-- =============================================================================
-- 0308_payment_embed.sql — letting a council put the payment screen on its own
-- website, without putting anything else there with it.
--
-- =============================================================================
-- WHAT IS BEING ASKED FOR, AND WHAT IT ACTUALLY MEANS
-- =============================================================================
-- "Allow access to this system through an iFrame on the council's website" is
-- one sentence, and the dangerous reading of it is "let the council's website
-- frame this application". That reading is wrong and would be the single worst
-- change ever made to this product.
--
-- This API's framing posture is `frame-ancestors 'none'` plus
-- `X-Frame-Options: DENY` on every response. That is not caution for its own
-- sake. It is what stops a page the council does not control from framing the
-- staff application, or the resident portal, and driving it with the signed-in
-- person's own session — clickjacking, and in an ERP that would mean clicks the
-- officer did not make landing in the rates ledger.
--
-- So nothing about the staff app or the resident portal becomes framable here.
-- What becomes framable is a NEW, SEPARATE, DELIBERATELY TINY SURFACE that can
-- do exactly one thing: take one payment, of one amount, that the council's own
-- server has already described, within a few minutes, once.
--
-- =============================================================================
-- THE PROPERTY THAT MAKES IT SAFE: THE EMBED KNOWS NOTHING
-- =============================================================================
-- The obvious way to build this is to let the frame look things up — "show the
-- ratepayer their balance and a Pay button". That is also how it leaks: whoever
-- holds a token could then read a ratepayer's balance, and the token travels in a
-- URL, through the council's web server, and into browser history.
--
-- So the embed READS NOTHING. The council's own server states the amount and the
-- description when it creates the payment request, server to server, with an API
-- key. The frame shows back only what it was given. It cannot name a resident, it
-- cannot look up an assessment, it cannot list anything, and it has no access to
-- a customer record at all — because the row it works from has no link to one
-- unless the council's server chose to put one there for its own receipting.
--
-- That also answers the resident-privacy rule this product is built around
-- without needing a special case: a surface that reads nothing cannot show one
-- resident another resident's information.
--
-- =============================================================================
-- ONE PARENT ORIGIN PER PAYMENT, NOT AN ALLOWLIST PER RESPONSE
-- =============================================================================
-- The council registers the origins it is allowed to frame from. But each
-- individual payment request names exactly ONE of them, chosen by the council's
-- server when it creates the request.
--
-- That is tighter than it looks, and it is the design decision this migration
-- exists to support. It means:
--
--   • the `frame-ancestors` header on that one embed response names ONE origin,
--     so even another of the council's own sites cannot frame that payment;
--   • the message sent back to the parent page when the payment finishes is
--     addressed to ONE exact origin, never to `*`. A postMessage to `*` inside a
--     frame is readable by whatever framed it, and "whatever framed it" is the
--     thing an attacker controls;
--   • there is never a moment where the code has to work out which of several
--     allowed origins it is talking to, which is where this kind of thing goes
--     wrong.
--
-- =============================================================================
-- AND NO COOKIES AT ALL
-- =============================================================================
-- A cross-site frame can only carry a cookie as `SameSite=None; Secure`, which
-- browsers are in the middle of blocking anyway. More to the point, a frame that
-- carried a session cookie would be a cross-site request-forgery surface: a page
-- that framed it would be making authenticated requests. The embed therefore has
-- no session, no cookie and no bearer token. It is authorised by an unguessable,
-- single-purpose, short-lived token that identifies one payment and grants
-- nothing else — which is also why there is nothing here for a forged request to
-- forge.
--
-- The token is stored as a SHA-256 hash, not as itself. A council's database is
-- backed up, and the tokens are short-lived but not instantaneous.
--
-- Idempotent and council-agnostic.
-- =============================================================================

-- --- The council's embed settings -------------------------------------------
CREATE TABLE IF NOT EXISTS property.payment_embed_config (
  id               integer PRIMARY KEY DEFAULT 1,
  -- OFF. A council that has not asked for this does not have it, and the first
  -- thing anybody does with a new feature is find out it was already on.
  enabled          boolean NOT NULL DEFAULT false,
  -- The origins this council may frame a payment from. Exact origins
  -- (scheme://host[:port]), never a pattern, never '*'. Validated on save.
  allowed_origins  text[] NOT NULL DEFAULT '{}',
  -- The API key the council's own web server authenticates with, server to
  -- server, to create a payment request. Sealed by the secret vault like the
  -- gateway credential beside it: it can start a payment in the council's name.
  api_key          text,
  -- How long an embed token is good for. Short, because the window is the
  -- exposure: a token that is valid for an hour is an hour in which a copied URL
  -- can still pay. Fifteen minutes is enough for somebody to find their card.
  token_ttl_seconds integer NOT NULL DEFAULT 900,
  -- What the council's finance team sees on a receipt taken this way, so a
  -- payment from the website is distinguishable from one taken at the counter.
  channel_label    text NOT NULL DEFAULT 'Council website',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_embed_single_row_chk CHECK (id = 1),
  -- A minute is too short to type a card number and a day is a day of exposure.
  CONSTRAINT payment_embed_ttl_chk CHECK (token_ttl_seconds BETWEEN 120 AND 3600)
);
INSERT INTO property.payment_embed_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_payment_embed_config_ts ON property.payment_embed_config;
CREATE TRIGGER trg_payment_embed_config_ts BEFORE INSERT OR UPDATE ON property.payment_embed_config
  FOR EACH ROW EXECUTE FUNCTION platform.set_row_timestamps();

COMMENT ON COLUMN property.payment_embed_config.api_key IS
  'The council''s own web server''s key for creating an embedded payment request, sealed by the secret vault (slot payments.embedApiKey). Never select this column into anything a request can return.';
-- The eleventh protected value, so the vault sweeps again. Same mechanism and
-- the same reason as 0196 and 0307: the sweep runs once per database and stamps
-- the marker, so a secret added afterwards would never be sealed. Safe to
-- re-run, because the sweep skips anything already sealed.
UPDATE platform.secret_state SET migrated_at = NULL WHERE id = 1;

COMMENT ON COLUMN property.payment_embed_config.allowed_origins IS
  'Exact origins (scheme://host[:port]) this council may frame a payment from. Never a wildcard and never a pattern: each payment request names ONE of these, and that one origin is what frame-ancestors and the completion postMessage are addressed to.';

-- --- The embed's half of a payment request ----------------------------------
ALTER TABLE property.gateway_request
  -- SHA-256 of the token, hex. Never the token. Looked up by this, so the lookup
  -- itself cannot be turned into a way of confirming a guess by timing a miss
  -- against the index rather than against a string comparison.
  ADD COLUMN IF NOT EXISTS embed_token_hash  text,
  -- The ONE origin that may frame this payment and the ONE origin the result is
  -- messaged to. Chosen by the council's server from its own allowlist.
  ADD COLUMN IF NOT EXISTS embed_parent_origin text,
  -- What the resident is told they are paying for. The council's server supplies
  -- it; this system does not look it up, which is what stops the frame being a
  -- way to read somebody's account.
  ADD COLUMN IF NOT EXISTS embed_description text,
  -- Which address created it, for the trail. A payment request that turns out to
  -- be fraudulent is a question about who asked for it.
  ADD COLUMN IF NOT EXISTS embed_created_from text,
  -- When the frame actually loaded, so a request that was created and never used
  -- is distinguishable from one somebody opened and abandoned.
  ADD COLUMN IF NOT EXISTS embed_opened_at   timestamptz,
  -- WHEN THIS PAYMENT WAS WRITTEN INTO THE REGISTER, and the claim that makes
  -- sure it is written once.
  --
  -- The gateway claim stops a repeated completion CHARGING twice: the loser is
  -- handed the winner's result instead of talking to the bank. But the loser is
  -- handed an APPROVED result, and the obvious code then goes on to receipt it —
  -- so one payment produces two receipts, the register disagrees with the bank
  -- by the amount of the payment, and the first thing anybody notices is a
  -- reconciliation that will not balance.
  --
  -- A second conditional claim, on this column, because the charge and the
  -- receipt are two separate things that each need protecting once. Found by
  -- reading back the embed code rather than by a test failing, which is the
  -- usual way the second half of a two-step gets missed.
  ADD COLUMN IF NOT EXISTS receipted_at      timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_gateway_request_embed_token
  ON property.gateway_request (embed_token_hash)
  WHERE embed_token_hash IS NOT NULL;

COMMENT ON COLUMN property.gateway_request.embed_token_hash IS
  'SHA-256 (hex) of the single-use embed token. The token itself is never stored: it is shown once, to the council''s own server, and travels in a URL.';
