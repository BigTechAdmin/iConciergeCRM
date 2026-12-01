# CRM compliance pack: coverage record

The coverage record for *iConciergeCRM build requirements: CRM compliance pack* v1.0 (27 items). When an item is built, its row here moves. Tested in db/mlr32test.js for items 1 to 9, db/mlr33test.js for items 10 to 19 and db/mlr34test.js for items 20 to 27. All 27 items are Met.

| Item | Name | Status | Build | Where it is |
| --- | --- | --- | --- | --- |
| 1 | Automatic branching in request workflows | Met | crm-2026-11-32 | Workflow builder, Automatic branching; request Workflow tab |
| 2 | Enforce allowed transitions | Met | crm-2026-11-32 | Workflow builder, Only allow the moves ticked above; Change status override |
| 3 | Reopen permission | Met | crm-2026-11-32 | Users and Roles, Reopen finalised requests; Change status |
| 4 | Parallel stages | Met | crm-2026-11-32 | Workflow builder, Parallel branches; request Workflow tab |
| 5 | Workflow versioning | Met | crm-2026-11-32 | Workflow builder version bar; Manage Workflows, Version column |
| 6 | Task dependencies | Met | crm-2026-11-32 | Workflow builder, Waits for; request Jobs, Waits for |
| 7 | Round-robin and workload assignment | Met | crm-2026-11-32 | Service Requests, Teams and Assignment (away comes from Acting details in My Workspace) |
| 8 | Reject an assignment | Met | crm-2026-11-32 | Request Workflow tab, Reject this assignment; Statistics, Rejected Assignments |
| 9 | Location-based routing | Met | crm-2026-11-32 | Service Requests, Location Routing (ArcGIS through GIS Layers); triage queue |
| 10 | Link related requests | Met | crm-2026-11-33 | Request, Related tab; history of both requests |
| 11 | Parent and child requests on screen | Met | crm-2026-11-33 | Request, Related tab; Finalise; Group Requests |
| 12 | Knowledge article approval | Met | crm-2026-11-33 | Knowledge Base article; Categories, Approval before publishing; Users and Roles, Approve articles |
| 13 | @mentions in internal notes | Met | crm-2026-11-33 | Request, Comments (type @) |
| 14 | Stop automated messages for one request | Met | crm-2026-11-33 | Request header, Stop automated messages |
| 15 | SLA breach reason | Met | crm-2026-11-33 | Finalise and Change status; Service Level tab; Service Levels and Escalation, Breach reasons and report |
| 16 | Social media channel | Met | crm-2026-11-33 | Service Requests, Social Media Channels; request Communications tab |
| 17 | Word export | Met | crm-2026-11-33 | Every Export menu; Rates reports; Scheduled reports |
| 18 | Configuration promotion between environments | Met | crm-2026-11-33 | Administration, Configuration Promotion |
| 19 | Map picker in the resident app | Met | crm-2026-11-33 | Resident app, report a problem, Pick the spot on a map |
| 20 | Field service connector | Met | crm-2026-11-34 | Administration, Integrations, Field service or works system (transport, mapping, signing secret); request Related tab, Field service; System Health |
| 21 | SFTP push for scheduled exports | Met | crm-2026-11-34 | Administration, Integrations, SFTP destinations (and Deliveries); Reports, Scheduled reports, Also push to SFTP |
| 22 | SIEM forwarding | Met | crm-2026-11-34 | Administration, Integrations, SIEM forwarding; System Health |
| 23 | Unsaved changes prompt | Met | crm-2026-11-34 | Every staff and resident form (the browser's own Leave site prompt) |
| 24 | Malware scanning of uploads | Met | crm-2026-11-34 | Administration, Security Settings, Malware scanning; System Health |
| 25 | Security classification marking on screens | Met | crm-2026-11-34 | Administration, Security Settings, Classification; the band on every staff screen |
| 26 | Security classification marking on exports | Met | crm-2026-11-34 | Every PDF, Word and Excel export, printed report and scheduled report |
| 27 | Approval for bulk exports | Met | crm-2026-11-34 | Administration, Security Settings, Export approval; Reporting, Export Requests (and My Workspace, My Export Requests, from build crm-2026-11-41, for an officer without the Reporting permissions); Users and Roles, Approve exports; Scheduled reports, Approve |

## Notes on build crm-2026-11-32

- A rule never finalises a request by itself, because finalising needs a closing comment. A move into a final stage waits for the officer.
- Enforcing allowed moves is a setting on each workflow. Workflows made in the builder start with it on. Workflows that existed before this build start with it off, so a council's boards do not change overnight; an administrator turns it on.
- A published workflow that no request has run on is changed in place. Once any request has used it, saving makes a draft.
- Nothing in this build repeats a feature the product already had: who is away comes from the Acting details in My Workspace and approved leave, ArcGIS layers come through the GIS Layers register, team leaders are the leaders already set for customer surveys, and the assignment record goes in the request's existing history.
- The items under "Not code: decisions for BTC" are not built and are left for BTC to decide.

## Notes on build crm-2026-11-33

- Parent and child requests use the parent link requests already had (the one triage fills), so the Group Requests list shows both kinds.
- Mentions notify through the staff notifications added in build 32; social media follows the shared mailbox intake (customer matching, the communications log and the reply path); Word export shares the zip writer the Excel export uses; the map pin reuses the property lookup behind Use my location.
- Configuration is matched by code. Tables with no code are matched by their natural key: a calendar and a knowledge category by name, a service level policy by request type and priority, a routing rule by request type, match and value. Statuses, the organisation structure, fee structures and zone layers are not carried and must already exist.
- A breach reason is optional unless the council makes it required, so no council's finalising changes on upgrade. Article approval is off until switched on.
- The bespoke funder report (grants) and the contributions and process map exports keep their own formats; the lists on those screens offer Word through the shared export menu.

## Notes on build crm-2026-11-34

- The field service system is one more channel on the outside connections exchange, so its work orders share the queue, the retry back-off, the log, the Send again button and the Integrations screen with the Planning Portal, fines, Pet Registry and transcription connections. Status, notes, completion details and photos come back to /api/field-service/inbound signed with HMAC SHA-256 (X-Signature), and are applied through the ordinary change of status, so the workflow still decides what moves are allowed.
- SFTP uses the OpenSSH sftp client in batch mode (built into Windows 10 and later and every Linux server), with the key from the key vault in a private temporary file for the seconds a delivery takes and the server's host key checked strictly. No new dependency. SFTP_BINARY names the client when it is not on the path.
- SIEM forwarding reads events the product already keeps (sign-ins, the access log, the audit trail and refused uploads), with a cursor per destination so each event is sent once. Failed staff sign-ins are now recorded as sign-in events as well, which also puts them on the sign-in report.
- Malware scanning speaks ClamAV's INSTREAM protocol over a TCP port. It runs in the one file store every attachment passes through and on every request body that carries a file, so a route that keeps a file in a column of its own is covered too. It is off until a council enters its scanner and switches it on.
- The classification is put in force for the life of each staff request and each scheduled report run, and the PDF, Word and Excel builders print it, so a file made by a route written later is marked without any change to that route.
- Export approval is off until a council sets a row limit. A holder of the Approve exports permission exports straight through, logged as theirs; nobody approves their own request or schedule. Changing a schedule withdraws its approval.
- The unsaved changes prompt watches the whole page rather than each form, so a form written later is covered the day it exists. Search boxes and list filters are not entries.

## Not code: decisions for BTC

Recorded in the pack and not met by building the product: hosting on an approved cloud (an Azure or AWS Sydney tenancy beside UpCloud), SOC 2 and ISO 9001, a privileged access management tool for production infrastructure and database access, and data loss prevention at the hosting and email layer (supported by item 27).
