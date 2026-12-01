-- =============================================================================
-- 0085_sso_breakglass_admin.sql
--
-- Marks the shipped first-run administrator as a BREAK-GLASS local sign-in.
--
-- WHY
-- Migration 0191 adds `platform.auth_policy.local_password_policy`. A council
-- that federates staff sign-in will, quite reasonably, want to set it to
-- 'sso_only' so a staff member's LGERP access is governed entirely by their
-- Entra ID account — one place to disable somebody when they leave.
--
-- The failure mode of that setting is total and permanent. If the identity
-- provider is misconfigured, its signing certificate expires, the tenant is
-- moved, or the council's outbound HTTPS to login.microsoftonline.com is
-- blocked by a firewall change on a Friday afternoon, then EVERY staff account
-- — including every administrator — is unable to sign in, and the only remedy
-- is somebody with database credentials editing a row by hand. That is not an
-- acceptable design for software delivered as a zip to a council that may have
-- no vendor on call.
--
-- The API enforces the other half of this: it refuses to switch to 'sso_only'
-- unless at least one active full administrator is either flagged like this or
-- has no federated identity at all. Seeding the flag here means the check can
-- never be the thing that blocks a council from turning federation on — the
-- answer is already in place on a clean install.
--
-- This flag does NOT bypass multi-factor authentication, and it does not weaken
-- anything on an install that never sets 'sso_only' (which is the default):
-- with the policy at 'allow', local passwords work for everyone regardless.
--
-- A council that has created its own named administrator should flag that
-- account and clear this one — Administration → System Users → Single Sign-On
-- shows which accounts are flagged.
--
-- Idempotent: sets a boolean that is already true on re-run, scoped to the one
-- seeded username, so a council's own accounts are never touched.
-- =============================================================================

UPDATE platform.app_user
   SET local_login_always_allowed = true
 WHERE username = 'gloria'
   AND NOT local_login_always_allowed;
