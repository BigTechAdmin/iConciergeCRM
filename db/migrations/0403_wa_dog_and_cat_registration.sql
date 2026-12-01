/* =============================================================================
 * 0403 WA DOG ACT 1976 AND CAT ACT 2011 REGISTRATION (WP13.01)
 *
 * The companion animals module was built to the NSW Companion Animals Act: one
 * lifetime registration, and annual permits for an entire cat or a dangerous
 * dog. A WA council registers dogs and cats under two other Acts:
 *
 *   * for one year, three years or the animal's lifetime;
 *   * a term registration runs to 31 October, the end of the registration year;
 *   * the fee depends on whether the animal is sterilised;
 *   * a pensioner pays half, and a working dog a quarter;
 *   * a dog must be microchipped to be registered, and a cat must be both
 *     microchipped and sterilised unless an approved breeder keeps it or a vet
 *     has certified it should not be.
 *
 * The council says which Act it registers under on its companion animal
 * settings, and the categories on offer follow. The fee figures seeded are the
 * prescribed amounts as we understand them, for the council to confirm.
 * ========================================================================== */
ALTER TABLE property.animal_registration DROP CONSTRAINT IF EXISTS animal_reg_kind_chk;
ALTER TABLE property.animal_registration ADD CONSTRAINT animal_reg_kind_chk CHECK (kind IN ('lifetime','annual_permit','term'));
/* A WA term registration expires, like an annual permit, on its 31 October. */
ALTER TABLE property.animal_registration DROP CONSTRAINT IF EXISTS animal_reg_expiry_chk;
ALTER TABLE property.animal_registration ADD CONSTRAINT animal_reg_expiry_chk CHECK (
  (kind = 'lifetime' AND expires_on IS NULL) OR (kind IN ('annual_permit','term') AND expires_on IS NOT NULL));
ALTER TABLE property.animal_registration ADD COLUMN IF NOT EXISTS term_years int;
ALTER TABLE property.animal_registration ADD COLUMN IF NOT EXISTS concession text;
ALTER TABLE property.animal_registration DROP CONSTRAINT IF EXISTS animal_reg_concession_chk;
ALTER TABLE property.animal_registration ADD CONSTRAINT animal_reg_concession_chk CHECK (concession IS NULL OR concession IN ('pensioner','working_dog','half_year'));
ALTER TABLE property.animal_registration ADD COLUMN IF NOT EXISTS exemption_reference text;

ALTER TABLE property.animal_settings ADD COLUMN IF NOT EXISTS jurisdiction text NOT NULL DEFAULT 'NSW';
ALTER TABLE property.animal_settings DROP CONSTRAINT IF EXISTS animal_settings_jurisdiction_chk;
ALTER TABLE property.animal_settings ADD CONSTRAINT animal_settings_jurisdiction_chk CHECK (jurisdiction IN ('NSW','WA'));
