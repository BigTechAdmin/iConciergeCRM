-- =============================================================================
-- 0087_community_event_permissions.sql — the finer Community Engagement
-- permissions, applied to roles a council has already built.
--
-- 0194 split the module's single view/edit pair into five:
--
--   community.view        see the module
--   community.edit        create and change events, types, campaigns, reminders
--   community.delete      delete
--   community.attendees   read and manage an ATTENDEE LIST — names, the
--                         organisations they represent, email addresses, phone
--                         numbers, and the register of who is overdue for a
--                         details refresh
--   community.send        SEND invitations, attendee notifications and the
--                         "please review your details" prompt
--   community.export      take an attendee list out of the system as a file
--
-- A module administrator (`community.*`) already holds all of them through the
-- wildcard, so the seeded records_officer and rates_officer roles need nothing.
--
-- WHY ONLY `community.attendees` IS GRANTED HERE, AND NOT send OR export
--
-- Managing an attendee list is the ordinary daily work of anybody who can
-- already create the event, and every one of those people can ALREADY read the
-- whole community contact register — including its email addresses and mobile
-- numbers — because listContacts has sat behind community.view since 0145.
-- Withholding the attendee list from them would be a fence around a gate that is
-- already open, and it would leave a council upgrading to find its engagement
-- team locked out of the new screens with nothing on screen to say why.
--
-- `community.send` and `community.export` are different in kind and are NOT
-- granted automatically. One reaches every stakeholder in the local government
-- area and cannot be un-sent; the other walks a spreadsheet of names, emails and
-- phone numbers out of the building. Those are decisions for whoever administers
-- the council's roles, taken deliberately, one role at a time — which is the
-- whole point of separating them.
--
-- Runs as a SEED, not in the migration, because migrations run BEFORE seeds and
-- the roles this has to reach are created by seed 0003.
-- Idempotent: re-running grants nothing twice.
-- =============================================================================

UPDATE platform.app_role
   SET permissions = array_append(permissions, 'community.attendees')
 WHERE 'community.edit' = ANY(permissions)
   AND NOT ('community.attendees' = ANY(permissions))
   AND NOT ('community.*' = ANY(permissions))
   AND NOT ('*' = ANY(permissions));
