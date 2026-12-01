-- =============================================================================
-- 0079_rates_payment_methods.sql — the ways a council accepts rates payments.
--
-- The resident app now asks the council what it accepts rather than assuming,
-- so the settings have to exist for the demo to show anything. Without this the
-- app falls back to the service's own defaults, which is correct behaviour but
-- shows no BPAY biller code and no surcharge — a payment screen with nothing
-- configured behind it looks broken rather than unconfigured.
--
-- cardSurchargePct is deliberately non-zero (0.7%, the same figure the venue
-- module ships with). A surcharge of zero would hide the one number the payment
-- screen most needs to get right: the difference between what comes off the
-- rates and what is charged to the card. A council sets its own in
-- Rates → Payment Methods.
--
-- Written with jsonb_set so it merges into whatever else is in council settings,
-- and skipped entirely where a council has already configured its own — a seed
-- must never overwrite a live configuration.
-- =============================================================================

UPDATE platform.council
   SET settings = jsonb_set(
         jsonb_set(COALESCE(settings, '{}'::jsonb), '{rates}', COALESCE(settings->'rates', '{}'::jsonb), true),
         '{rates,payment}',
         '{
            "methods": { "bpay": true, "auspost": true, "directDebit": true, "centrepay": false, "card": true, "eft": true },
            "bpayBiller": "448899",
            "cardSurchargePct": 0.7,
            "instalments": "quarterly"
          }'::jsonb,
         true)
 WHERE settings #> '{rates,payment}' IS NULL;
