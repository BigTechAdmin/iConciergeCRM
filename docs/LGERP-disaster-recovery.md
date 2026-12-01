# LGERP disaster recovery plan

Requirements list v0.1, Release 1, module M03: WP18.04, WP18.11, WF-H3, BR-E01, BR-E02, BR-E05, BR-E07, WP18.05, WP18.12. Delivered in build `m03-2026-10-31b`.

This is the plan for getting LGERP back after a failure, how it is tested, and how a council takes all of its data with it when it leaves. It is written for the council's IT contact and for Big Technology Consulting's support staff.

## The objectives

| | Objective | What it means |
| --- | --- | --- |
| **RPO** (recovery point) | **24 hours** | At worst, the council loses the work done since the last nightly backup. |
| **RTO** (recovery time) | **8 hours**, clock hours | From the decision to recover to staff signing in again. |
| **Restore test** | **at least every quarter** (92 days) | A real backup restored and checked. System Health goes red when one is due. |
| **Disaster recovery exercise** | **at least once a year** | A full recovery onto another machine, recorded on System Health. |

The RPO holds because `Backup.bat` runs nightly from Task Scheduler and System Health already goes red when the last backup is older than 36 hours. The RTO is checked by every restore test, which measures the actual restore time on the council's own server and records it against the 8 hours, so the figure is evidence rather than an estimate.

## What has to survive

Three things, kept in two places:

1. **The database backups**: `backups\lgerp_YYYY-MM-DD_HHMMSS.dump`, fourteen kept. Copy the folder off the server every day (a second disk, a file server, offsite storage).
2. **The attachment files**, only if the council has moved attachments out of the database (RUNBOOK 7.3). `Backup.bat` copies them beside the dump when it can reach them, and says loudly when it cannot.
3. **The keyring**: `%PROGRAMDATA%\LGERP\secret-keyring.json`. It opens the stored credentials, sealed attachments and, when backups are encrypted, the backups themselves. Keep a copy **somewhere other than the backups** (the council's password vault, or a sealed envelope in the safe). A keyring kept beside the backups is a key taped to the lock.

## Encrypted backups

`Backup.bat -Encrypt`, or `$env:LGERP_BACKUP_ENCRYPT = '1'` in `local-config.ps1` for every scheduled run, encrypts each dump with AES-256-GCM using a key derived from the keyring. The dump keeps its name.

- Before the plain dump is replaced, the encrypted copy is opened again and compared byte for byte. If that fails, the plain dump is kept and the run says so.
- The file names the key it was made with, by the same key id System Health and the secrets screen show, so a dump made before a key rotation still opens while the old key is in the keyring.
- A dump that has been altered, or is opened with the wrong keyring, is refused.
- `Restore.bat` and `Restore-Test.bat` open an encrypted dump themselves, to a temporary file that is removed afterwards.
- System Health records each encrypted backup as encrypted.

The database volume and the server disk are encrypted at the hosting layer (BitLocker on a council server; volume encryption at the hosting provider). That is a setting of the machine, not of LGERP, and is recorded in the council's ISO 27001 register.

## Testing a restore

**Restore-Test.bat**, on the database server. It:

1. finds the newest production backup (or takes `-File`);
2. opens it if it is encrypted;
3. restores it into a scratch database on the same server, timing the restore;
4. compares the scratch copy with the live database: the number of tables, the council, the migration level, and the row counts of the key registers (properties, customers, rates assessments and transactions, journals and ledger lines, service requests, employees, users);
5. drops the scratch database;
6. records the result on **System Health, Restore tests**: when, which file, how old the backup was against the RPO, how long the restore took against the RTO, each check, and pass, partly worked or fail.

The live database is only read, apart from that one record. A backup that cannot be opened is recorded as a failed test, not skipped. Schedule it quarterly in Task Scheduler beside the nightly backup.

## Recovering

**The server has failed and a new one is built.**

1. Install PostgreSQL and LGERP as in RUNBOOK section 10 (`Setup.bat`).
2. Put back the keyring at `%PROGRAMDATA%\LGERP\secret-keyring.json`. Compare its key ids with `keyringKeyIds` in the `last-backup.json` beside the dumps.
3. Copy the backups folder (and the attachments folder, if there is one) onto the new server.
4. `Restore.bat`, choose the newest backup. It opens an encrypted one with the keyring.
5. `Start.bat`, then confirm `http://localhost:3000/health` shows the expected build and System Health is green.
6. Tell staff what was lost: everything after the time in the backup's name.

**Only the database is damaged.** `Restore.bat` on the same server. `Restore.bat -Into lgerp_scratch` first if there is any doubt which backup is good; it restores beside production without touching it.

**A mistake was made, not a failure** (a bulk update run against the wrong records). Restore the last good backup into a scratch database with `-Into`, and copy the affected rows back. The audit trail shows exactly what changed and when.

## The yearly exercise

Once a year the council and Big Technology Consulting recover LGERP onto a different machine from the offsite copies, following "The server has failed" above, and time it from start to staff signing in. Record it on **System Health, Restore tests, Record a restore test done by hand**: the date, where it was restored, the backup used and its age, how long it took, and what was checked. That record, with the quarterly scripted tests, is the evidence an auditor asks for.

## Test environments without the real people

`Refresh-Test.bat -Contacts Scramble` copies production into the test environment and then:

- replaces every email address and mobile number, so nothing in the copy can reach a real person;
- gives residents, their contacts, staff, job applicants, community contacts, consultation participants, coaches, household members, hardship applicants and nominated drivers invented names and postal addresses, each person keeping one consistent invented name;
- removes tax file numbers, staff bank details, licence numbers, concession card and Centrelink references, medical notes and emergency contacts, and reduces dates of birth to the year.

Property addresses, organisations and councillors are kept: the land register is what rates, waste and the maps run on. Free text an officer typed is not rewritten, so the copy stays protected by the outbound block and by access to the test environment.

## Leaving: the exit export

The data is the council's. **System Health, Exit export, Make an exit export now** (system configuration permission) writes everything to one folder on the server:

| | |
| --- | --- |
| `tables\` | a CSV file for every table in every part of the database (property, platform, audit, metadata, records disposal, process maps, imports, reporting), UTF-8, with a header row |
| `files\` | every attachment, decrypted, as the file it was, and any other stored file such as the council logo |
| `schema.json` | the columns and data types of every table |
| `manifest.json` | the counts, the build, and a SHA-256 checksum for every file |
| `README.txt` | what the folder is, and the statement that the data belongs to the council |

Credentials are left out and named in `schema.json`: password hashes, second factor seeds, API keys and secrets, sign-in and single-use link tokens, the ATO machine credential and its password, and the wallet signing certificates. They are not council data and are of no use anywhere else. Short digests (such as a SHA-256) are written into the CSV as hex. Bank details and tax file numbers are included, so the folder is kept as securely as the database.

What counts as a credential is decided by name patterns in `exit-export.service.ts`. A column whose name looks like a credential but is not one (a certificate number, a key hint, a ticket's admission code) is listed there with the reason it stays in, and `db/recoverytest.js` fails the build when a new column that looks like a credential is exported without either being left out or explained.

On exit, Big Technology Consulting hands the council, within 20 business days of the request:

1. the exit export folder (CSV and documents);
2. the newest database backup in PostgreSQL's own format, decrypted, for a council that wants SQL;
3. written confirmation of the date the hosted copies and backups will be deleted.

Every exit export is listed on System Health with who started it and its counts, and is recorded in the audit trail.

## The sign-in log for an auditor

**Audit Trail, Reports, Export sign-in events** writes every sign in, sign out and failed sign in between the chosen dates as CSV, with the login name, the user, the IP address and the browser. The export is recorded under Who exported, like every other audit export.

## Where it lives

| | |
| --- | --- |
| Migration | `0334_restore_tests.sql` |
| Scripts | `Restore-Test.bat` with `db/restore-test.js`, `db/backup-crypt.js`, `Backup.bat -Encrypt`, `Restore.bat`, `Refresh-Test.bat` |
| API | `apps/api/src/ops/recovery.*`, `apps/api/src/ops/exit-export.service.ts`, `GET /api/audit-trail/sign-ins.csv` |
| Screens | Administration, System Health (Restore tests, Exit export); Audit Trail, Reports |
| Tests | `db/recoverytest.js`, `db/environmenttest.js` |
