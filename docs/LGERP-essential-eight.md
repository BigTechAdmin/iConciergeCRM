# LGERP, Essential Eight and independent testing

Requirements list v0.1, Release 1, module M03, WP18.14 (also WP18.16). Testing commitments confirmed by BTC on 2 November 2026: penetration testing is carried out regularly, and BTC commits to independent penetration testing when a council requires it.

The Australian Signals Directorate's Essential Eight is eight mitigation strategies, each assessed at a maturity level from one to three. For a council's ERP three parties each hold part of every strategy: the **application** (LGERP itself), the **hosting** (BTC's hosted service, or the council's own servers for an on-premises install) and the **council's own devices and staff**. This sets out what each does.

**Target, proposed:** Maturity Level Two for the hosted service, assessed against the current ASD Essential Eight Maturity Model, for BTC to confirm. Maturity is assessed for the environment as a whole, so the council's own endpoints are part of the council's own assessment, not this one.

## The eight strategies

| Strategy | What LGERP does | What the hosting does (proposed) | What the council does |
| --- | --- | --- | --- |
| **1. Application control** | Ships no executables at all: the package is source, scripts and vendored libraries, verified file by file against its manifest at install and while running (System Health shows the result). The PowerShell scripts can be code-signed (CODE-SIGNING.md) | Allow-listing on the servers so only the Node runtime, PostgreSQL and the signed LGERP scripts run | Application control on staff computers |
| **2. Patch applications** | Each release carries a software bill of materials. An upgrade takes a backup first, and Rollback.bat returns to the previous release. The dependency set is small (about a dozen runtime libraries) and pinned, so a vulnerable library is found and replaced quickly | Patch Node and PostgreSQL within two weeks of a release, and within 48 hours where an exploit exists | Keep browsers current, since the staff app runs in one |
| **3. Configure Microsoft Office macro settings** | Not applicable to the application: LGERP produces documents and reads Word files without macros, and never asks anyone to enable one | Not applicable on the servers | Block macros from the internet on staff computers |
| **4. User application hardening** | A Content Security Policy, frame protection and strict headers on every response; uploads are limited to safe formats, with SVG, HTML and XML refused; the knowledge base sanitises what it shows | Only the reverse proxy is reachable from outside, with TLS and current cipher settings | Harden browsers on staff computers |
| **5. Restrict administrative privileges** | Permissions are per module and per action, and the full administrator grant is held by few. The last administrator cannot be removed. Roles can come from Entra groups, so leaving the organisation removes access. Privileged sign-ins can be exported from the Audit Trail for review | Separate administrator accounts for server administration, used only for that, with no email or web browsing | Review who holds administrator roles, at least quarterly |
| **6. Patch operating systems** | Not applicable to the application | Patch the server operating system within two weeks, within 48 hours where an exploit exists, and replace unsupported versions | Patch staff computers |
| **7. Multi-factor authentication** | Time-based one-time codes, or single sign-on through the council's own identity provider where its multi-factor policy applies. Multi-factor can be made compulsory for any role, and for administrators it should be | Multi-factor for every administrator of the hosting | Require multi-factor in its identity provider, and on remote access |
| **8. Regular backups** | Nightly backups, encrypted with AES-256-GCM, a quarterly restore test that records its result, and the yearly recovery recorded on System Health against an 8 hour recovery time and 24 hour recovery point | Backups held away from the servers, with the keyring copy kept separately | Keep the keyring copy for an on-premises install |

## Monitoring and intrusion detection

- **The application** keeps a tamper-evident audit trail of every change and every sign-in, refuses repeated failed sign-ins, and its watchdog reports database, queue, backup, disk and email health on System Health.
- **The hosting**, as BTC states it: host intrusion detection and security monitoring with Wazuh. Alerts go to BTC's support team.

## Independent penetration testing (proposed)

- **Every year**, and after any major release, by an independent tester holding CREST or equivalent accreditation, covering the staff app, the resident app, the API and the hosting.
- **Findings** are fixed by severity (critical within two weeks, high within a month) and retested, and a summary letter is available to the council on request.
- **Between tests**, the release gate runs its own security and penetration suites on every build: access control on every route, injection, cross-site scripting, request forgery, path traversal and the hosted payment pages.

BTC confirmed on 2 November 2026 that penetration testing is carried out regularly and that independent testing is commissioned when a council requires it. The accreditation of the tester and the fix times above remain as proposed.

## Where it lives

| | |
| --- | --- |
| Evidence in the product | System Health (package check, backups, restore tests); Audit Trail (privileged sign-ins); Administration, Users & Roles (multi-factor by role) |
| Related | `ISO27001.md` (Annex A mapping), `SECURITY-REVIEW.md`, `docs/LGERP-disaster-recovery.md` |
