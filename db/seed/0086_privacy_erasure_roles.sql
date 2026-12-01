-- =============================================================================
-- 0086_privacy_erasure_roles.sql
--
-- Two roles for the resident erasure workflow, and deliberately NO grant to any
-- existing role.
--
-- WHY NOTHING IS GRANTED TO THE ROLES A COUNCIL ALREADY HAS
-- Seed 0081 handed `lowcode.run` to every role that already held something,
-- because that was a baseline being restored — nothing a person could do
-- yesterday should have stopped working today. This is the opposite case. Nobody
-- could erase a resident yesterday, the act is irreversible, and quietly adding
-- the ability to destroy council records to the Rates Officer role because it
-- happened to have permissions already would be indefensible. Erasure is granted
-- deliberately, by a person, to a named officer, or it is not granted.
--
-- WHY TWO ROLES AND NOT ONE
-- Segregation of duties. The service refuses an execution by the same officer
-- who approved it, because an irreversible destruction of records carried out at
-- the request of a member of the public, authorised and performed by one person,
-- is the shape of every records-destruction problem an auditor ever finds. Two
-- roles is how that rule is meant to be held:
--
--   Privacy Officer   verifies identity, assesses against the named rules, and
--                     decides. Cannot execute.
--   Records Manager   executes an approved erasure, and records or lifts a legal
--                     hold. Cannot assess or decide — including on a record they
--                     have placed a hold over, which is the point.
--
-- The System Administrator role holds '*' and therefore holds both. That is not
-- a hole: the decided_by <> executed_by rule is enforced in code on the ACTUAL
-- user, so a single administrator still cannot approve and run the same erasure.
--
-- Both roles get `customers.view` because an erasure request has to be raised
-- against a person somebody can find, and neither gets `customers.edit`: a
-- privacy officer has no business editing the record they are deciding about.
--
-- Idempotent — ON CONFLICT on the role code, so re-seeding, or seeding after an
-- administrator has adjusted the permissions by hand, changes nothing.
-- =============================================================================

INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES
  ('privacy_officer', 'Privacy Officer',
   'Records and assesses resident erasure requests under the Privacy and Personal Information Protection Act, verifies identity and decides. Cannot carry out an erasure — a second officer does that.',
   ARRAY['privacy.view','privacy.edit','privacy.assess','privacy.breach','customers.view'], true),
  ('records_manager', 'Records Manager',
   'Carries out an approved erasure and manages legal holds. Cannot assess or decide an erasure request — that is the Privacy Officer''s role, and the two are deliberately different people.',
   ARRAY['privacy.view','privacy.execute','privacy.hold','customers.view'], true)
ON CONFLICT (code) DO NOTHING;
