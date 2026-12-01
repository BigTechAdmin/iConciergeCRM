# LGERP, roles from Entra and leavers switched off

Requirements list v0.1, Release 1, module M03: WF-H8. Delivered in build `m03-2026-10-31b`.

## What this delivers

| Item | What it asked | Now |
| --- | --- | --- |
| WF-H8 | Entra group to role mapping | Built: **Roles follow Entra groups**, on the Single Sign-On screen |
| WF-H8 | Automatic leaver deprovisioning from Entra | Built: **SCIM provisioning**; a leaver is switched off and every session ends |
| WF-H8 | Privileged access logged separately | Built: **Privileged sign-ins** export on the Audit Trail |

## Roles from Entra groups

Administration, System Users, **Single Sign-On**, Roles from Entra groups.

1. In Entra, add a groups claim to the LGERP app registration: Token configuration, Add groups claim, **Groups assigned to the application**. That keeps the token small and sends only the groups that matter.
2. In LGERP, map each group to a role. A group is named by its Entra **object id** (from the group's Overview page in Entra), an **app role** value if the council uses app roles, or a group's name as SCIM sends it. Give each a priority: where a person is in several mapped groups, the lowest number wins, so Finance Managers (10) outranks Finance Officers (20) and All Staff (100).
3. Tick **Roles follow Entra groups** and save.

From then on, every single sign-on sets the person's role from their groups. Promoting someone in Entra promotes them in LGERP at their next sign-in.

Someone in none of the mapped groups either **cannot sign in** (recommended), with a message saying to ask for the right group, or signs in with the role they already hold. When they cannot sign in, no account is created for them.

**Break-glass administrators are never changed**, whatever their groups. A mapping mistake cannot take the council's own administrators out of LGERP.

Each role change is in the audit trail, and the sign-in log says the role came from a group and which one.

## SCIM provisioning

Same screen, **Automatic provisioning (SCIM)**.

1. Tick **Accept provisioning from Entra** and save.
2. **Make a token**. It is shown once; LGERP keeps only a hash of it. Making a new one stops the old one working.
3. In Entra: Enterprise applications, LGERP, Provisioning, **Automatic**. Paste the **Tenant URL** shown on the screen (`https://<server>/api/scim/<council code>/v2`) and the token, then **Test Connection** and start provisioning.

Entra then:

- **creates** an account for each person assigned to the application, with no LGERP password (they sign in through Entra). An account the council made by hand with the same email is linked, not duplicated;
- keeps names and email addresses current;
- keeps group membership, which sets the role through the same mapping when roles follow groups;
- **switches off a leaver.** When someone is removed from the application or disabled in Entra, their LGERP account is switched off within the provisioning cycle and **every session they hold ends at once**. Nothing is deleted: their history, approvals and the audit trail stay whole. Re-hired, Entra switches the account back on.

Break-glass and service accounts are never changed or switched off by provisioning. The server must be reachable from Microsoft's provisioning service for SCIM to work; a council with no inbound access uses roles from groups at sign-in, and switches leavers off by hand.

## Privileged sign-ins

Audit Trail, Reports, **Privileged sign-ins** exports, for the chosen dates, the sign-ins of accounts whose role holds every permission, any administration permission, or sealing the audit trail. It sits beside **Export sign-in events**, which holds everyone. Both exports are recorded under Who exported.

## Where it lives

| | |
| --- | --- |
| Migration | `0335_entra_groups_scim.sql` |
| API | `apps/api/src/identity/group-roles.service.ts`, `apps/api/src/auth/scim.*` |
| Screens | Administration, System Users, Single Sign-On; Audit Trail, Reports |
| Tests | `db/entratest.js` |
