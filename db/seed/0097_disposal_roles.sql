-- =============================================================================
-- 0097_disposal_roles.sql
--
-- WHO MAY SENTENCE, WHO MAY AUTHORISE, AND WHY THEY ARE DIFFERENT PEOPLE.
--
-- 0215 puts the two-person rule in the schema (`run_two_person_chk`: the
-- authoriser cannot be the proposer). A constraint that nobody can satisfy is
-- not a control, it is a broken feature — so the roles that make it satisfiable
-- have to exist out of the box, or the first council to try a disposal run
-- discovers the rule by being unable to finish.
--
-- The split mirrors the one 0086 made for privacy erasures, for the same reason
-- and with the same shape:
--
--   • The RECORDS MANAGER does the records work — places and releases holds,
--     proposes what is due, and carries out a run once it has been authorised.
--     This is the person who knows the authority and the corpus.
--
--   • The DISPOSAL AUTHORISING OFFICER does one thing: looks at a proposed list
--     and says yes. In a council this is a delegation of the General Manager's,
--     and it is deliberately NOT bundled with the records work — the whole
--     defence of an automated destruction is that somebody who did not build the
--     list looked at it.
--
-- Neither role gets `admin.config`. Sentencing is not configuration, and a
-- records officer should not need the keys to the machine to do their job — the
-- Export for EDRMS screen was deliberately gated the other way (admin.config AND
-- migration.run) because it decrypts everything at once; this is the opposite
-- case and gets its own permissions.
--
-- The System Administrator role holds '*' and therefore holds both halves. That
-- is not a hole: the two-person rule is enforced on the ACTUAL user id, so one
-- administrator still cannot propose and authorise the same run — they can only
-- be the second person on somebody else's.
--
-- Idempotent — ON CONFLICT on the role code, so re-seeding, or seeding after an
-- administrator has adjusted permissions by hand, changes nothing.
-- =============================================================================

INSERT INTO platform.app_role (code, name, description, permissions, is_system)
VALUES
  ('disposal_authoriser', 'Disposal Authorising Officer',
   'Authorises a proposed disposal run under the council''s retention and disposal authority. Deliberately cannot propose one: the person who authorises a destruction must not be the person who assembled the list.',
   ARRAY['disposal.view','disposal.authorise'], true)
ON CONFLICT (code) DO NOTHING;

-- The Records Manager already exists (0086) for the privacy side. Sentencing and
-- disposal are the same person's job, so the permissions are ADDED to that role
-- rather than a second records role being invented.
--
-- Written as a union so it is idempotent and so it cannot remove a permission an
-- administrator granted by hand — the seed's job is to make the shipped role
-- usable, not to be the last word on it.
UPDATE platform.app_role
   SET permissions = ARRAY(
         SELECT DISTINCT unnest(permissions || ARRAY[
           'disposal.view','disposal.hold','disposal.propose','disposal.execute']))
 WHERE code = 'records_manager'
   AND NOT (permissions @> ARRAY['disposal.view','disposal.hold','disposal.propose','disposal.execute']);

COMMENT ON TABLE platform.app_role IS
  'Roles and the permissions they carry. Two pairs are deliberately split across different people and enforced on the actual user id, not merely by permission: erasure assess/execute (0086) and disposal propose/authorise (0097).';
