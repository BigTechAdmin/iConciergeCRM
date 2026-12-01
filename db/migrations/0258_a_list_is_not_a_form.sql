/* =============================================================================
 * A LIST CELL IS NOT A FORM PLACEHOLDER.
 *
 * Idempotent.
 *
 * `empty_text` has been doing two jobs. On a FORM it is the prompt in an empty
 * control: "Select..." in a dropdown, "name@example.com" in an email box. In a
 * REGISTER, EntityGrid printed the same string into every blank cell, so the
 * Customers register showed an italic "Select..." in the Title column of all
 * fourteen rows, as though a read-only list were full of unfilled dropdowns.
 *
 * The email one is the reason this is a migration rather than a note. A
 * customer with no email address would have rendered "name@example.com" in the
 * EMAIL column of a register staff read to decide who to contact: a plausible
 * address, in the place a real one goes, for a person who has none. No customer
 * in the sample data has an empty email, so it was never seen. It was reachable.
 *
 * So the two jobs get two columns. `empty_text` stays exactly as it is and keeps
 * driving forms. `list_empty_text` is what a register prints, it is NULL by
 * default, and a NULL prints nothing at all — which is what a blank cell in a
 * register has always meant.
 *
 * The values carried across are the ones that were already written as
 * statements about absence rather than as prompts ("No current owner", "Not
 * scheduled"). A prompt is left behind on purpose.
 * ===========================================================================*/

ALTER TABLE meta.field_definition
  ADD COLUMN IF NOT EXISTS list_empty_text text;

/* The backfill is NOT here. Migrations run before seeds, so on a fresh install
 * there are no field definitions yet for this to update, and an UPDATE that
 * silently matched nothing is how a fix comes to be believed in without ever
 * having run. Seed 0115 does it, which covers a fresh install and an upgrade
 * alike. */
