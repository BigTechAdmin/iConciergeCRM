-- =============================================================================
-- 0210_resident_app_reach.sql
--
-- Answers ONE question, and is built so that it cannot answer any other:
--
--     "Of the residents opening this council's app, what share are running it
--      installed to the home screen, and on which platform?"
--
-- WHY THE QUESTION MATTERS
-- -----------------------------------------------------------------------------
-- On iOS, web push works only after the resident has tapped Share → Add to Home
-- Screen. There is no API that lets the app detect that or ask for it, so the
-- app now shows a one-time explanation card (apps/mobile/src/components/
-- InstallPrompt.tsx). Whether that card works — and whether iOS push is a real
-- channel for this council or a fiction — is the whole of the case for or
-- against building a native app, and until now it was guessed at. NATIVE-APP.md
-- says so in as many words.
--
-- WHY IT IS A COUNTER AND NOT A LOG — READ THIS BEFORE ADDING A COLUMN
-- -----------------------------------------------------------------------------
-- This is a council's resident app. Whatever is recorded here is recorded about
-- members of the public who had no say in it, so the design rule is that there
-- must be NOTHING IN THE TABLE THAT COULD BE ABOUT A PERSON. Not pseudonymised,
-- not hashed — absent.
--
-- A row is four values: a date, a platform, whether it was installed, and a
-- number. There is no customer_id, no portal account, no session, no device or
-- installation identifier, no IP address, no user-agent string, and no time of
-- day. The most specific fact this table can state is "on 5 September, 37
-- installed iPhone opens". Nothing in it can be joined to a person, which means
-- there is nothing here to disclose under a GIPA application, nothing to erase
-- under an erasure request (see 0208_privacy_retention.sql), and nothing to
-- re-identify. The privacy protection is the SHAPE of the table, not a policy
-- written next to it.
--
-- The counted unit is deliberately "a device on a day", not "an open": the app
-- reports at most once per calendar day and remembers that it has (in the
-- browser's own storage, which never leaves the device). That is what makes the
-- number close to "how many residents", without ever storing anything that
-- identifies a device. It is best-effort by design and can only under-count in
-- the direction of caution — clearing site data or using a second browser looks
-- like a second device — and it is not, and must not become, a unique count.
--
-- WHAT IT CANNOT TELL YOU, so nobody reads more into it than is there:
--   * nothing about residents who never sign in — the report is made by the
--     signed-in app, because that is the population push is for;
--   * nothing about an individual's behaviour, ever;
--   * nothing exact — a resident who uses two browsers counts twice.
--
-- RETENTION. Six numbers a day is roughly two thousand rows a year, so there is
-- no housekeeping sweep and nothing to schedule. A council that wants the table
-- emptied can TRUNCATE it at any time and lose nothing but the trend.
-- =============================================================================

CREATE TABLE IF NOT EXISTS platform.resident_app_reach (
  -- The calendar day, in the council's own reckoning (the server's date).
  day           date    NOT NULL,
  -- Coarse on purpose. 'ios' and 'android' are the two that decide the native
  -- question; everything else — desktop, tablets that are neither, anything new
  -- — is 'other', because splitting it finer would start to describe devices.
  platform      text    NOT NULL CHECK (platform IN ('ios', 'android', 'other')),
  -- 'installed' = launched from the home screen (display-mode: standalone, or
  -- navigator.standalone on iOS). 'browser' = opened in a browser tab.
  display_mode  text    NOT NULL CHECK (display_mode IN ('installed', 'browser')),
  -- How many devices reported that combination that day. A plain integer; there
  -- is no row behind it.
  devices       integer NOT NULL DEFAULT 0 CHECK (devices >= 0),
  PRIMARY KEY (day, platform, display_mode)
);

COMMENT ON TABLE platform.resident_app_reach IS
  'Daily counts of resident-app opens by platform and installed/browser. Contains no identifier of any kind, by design — see 0210_resident_app_reach.sql. Do not add a column that could be about a person.';
