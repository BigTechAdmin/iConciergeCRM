-- ============================================================================
-- CONSENT IS RECORDED, NOT ASSUMED.
--
-- property.community_contact.consent_email and consent_sms were created
-- NOT NULL DEFAULT true. Every column default answers a question, and the
-- question these two answer is "may the council send this person a mail-out",
-- which no database can answer on a person's behalf.
--
-- It mattered because the importer never mentioned either column
-- (community.service.ts, INSERT ... (organisation_id, title, first_name, …,
-- source)), so a council importing a stakeholder spreadsheet recorded every
-- person on it as having consented to email AND SMS. Nobody asked them. The
-- campaign audience gate only excludes an explicit false
-- (`r.consentEmail === false`), so those rows were fully eligible for the next
-- mail-out, and the register said they had agreed to it.
--
-- The safe direction is the default. This mirrors the convention the
-- attachment tables already use, where unstated means private, and it is the
-- opposite of the one this column shipped with.
--
-- WHAT THIS DOES NOT DO, deliberately: it does not rewrite a single existing
-- row. ALTER COLUMN SET DEFAULT changes what happens to rows created from now
-- on and leaves stored values alone. A council that has genuinely collected
-- consent and recorded it by leaving the default alone would otherwise have
-- its whole contact register silently opted out, and a mail-out that stops
-- working is a support call rather than a fix. The stored values cannot
-- distinguish "agreed" from "never asked", which is the real cost of the
-- original default and cannot be undone here. What CAN be done is stop it
-- growing, and tell the council the count, which is why the import result now
-- reports how many contacts arrived without consent.
-- ============================================================================

ALTER TABLE property.community_contact ALTER COLUMN consent_email SET DEFAULT false;
ALTER TABLE property.community_contact ALTER COLUMN consent_sms   SET DEFAULT false;

COMMENT ON COLUMN property.community_contact.consent_email IS
  'May receive email mail-outs. Defaults to false: consent is recorded, never assumed. Rows created before migration 0282 defaulted to true and cannot be distinguished from a recorded yes.';
COMMENT ON COLUMN property.community_contact.consent_sms IS
  'May receive SMS mail-outs. Defaults to false: consent is recorded, never assumed. Rows created before migration 0282 defaulted to true and cannot be distinguished from a recorded yes.';
