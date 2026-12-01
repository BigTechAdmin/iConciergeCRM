-- =============================================================================
-- 0156_bpoint_demo.sql — BPOINT configured as far as a shipped file honestly
-- can, so the only thing left is the password.
--
-- =============================================================================
-- WHY THE PASSWORD IS NOT IN HERE, AND WILL NOT BE
-- =============================================================================
-- BPOINT is already this product's default gateway (0072, 0140): it is the one
-- the resident app pays through unless a council names another. What it has
-- never had is a MERCHANT NUMBER or a USERNAME, so "the default gateway" meant
-- the default simulator, and a council going live had three things to find.
--
-- Two of those three are not secret. The merchant number is printed on the
-- council's own BPOINT statements and the API username is issued with it;
-- neither can take a cent on its own, and both are exactly the kind of thing
-- that should already be filled in. So they are here.
--
-- The PASSWORD is not, and this is a decision rather than an omission. It is
-- the credential that can take money from a resident's card through the
-- council's own merchant facility. Writing it into a .sql file would put it
-- in plaintext inside every copy of the delivered zip, in every backup of
-- every database that seed ever ran against, and in the console output of
-- anyone who runs the seed with logging on. The product seals every other
-- credential it holds with a key kept outside the database (0307), and a seed
-- file cannot seal anything, because the key is generated per install.
--
-- So the password is typed ONCE, on Administration, Payment gateways, into
-- the field that stores it sealed. The screen says what is still needed and a
-- Test the connection button says whether it was typed correctly, which is a
-- question this product could not answer at all until this build.
--
-- =============================================================================
-- AND THE MODE STAYS SIMULATOR
-- =============================================================================
-- Switching this seed to `live` would make every payment in a demonstration
-- install, and every payment in a test run, a real call to the Commonwealth
-- Bank. The install goes live when a council decides it does, on the screen,
-- with its own credentials and its own test. What the mode does NOT affect is
-- which gateway a resident pays through: that is `is_default`, and it is
-- BPOINT either way.
-- =============================================================================

-- @demo-begin

UPDATE property.payment_gateway
   SET merchant_id  = COALESCE(NULLIF(merchant_id, ''), 'DEMONSTRATIO2112'),
       api_username = COALESCE(NULLIF(api_username, ''), 'BPointTest'),
       api_url      = COALESCE(NULLIF(api_url, ''), 'https://www.bpoint.com.au/webapi/v3'),
       /* ACTIVE AND DEFAULT, said again here rather than assumed. A council
          that switched to another gateway while testing and switched back
          would otherwise find BPOINT configured and not selected. */
       is_active    = true,
       is_default   = true,
       updated_at   = now()
 WHERE code = 'BPOINT';

/* ONE DEFAULT, which the save route enforces and nothing enforced on the
   table. Two defaults is not a louder preference, it is a coin toss for every
   payment a resident makes, decided by whichever row the query returned
   first. */
UPDATE property.payment_gateway
   SET is_default = false, updated_at = now()
 WHERE is_default AND code <> 'BPOINT';

-- @demo-end
