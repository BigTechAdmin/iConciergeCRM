# LGERP, encryption at rest

Requirements list v0.1, Release 1, WP18.03 and WP18.10 (BR-E01: AES-256 for databases, files and backups, including non-production copies). Delivered in build `m05-2026-11-01c`.

## Each layer, and who encrypts it

| Layer | How it is encrypted | How LGERP knows |
| --- | --- | --- |
| Database files | The disk they live on: BitLocker (XTS-AES 256) on Windows, LUKS on Linux, or the hosting provider's volume encryption. PostgreSQL has no at-rest encryption of its own | Recorded by the council in `LGERP_DISK_ENCRYPTION` in local-config.ps1. An attestation, and the checklist says so |
| Documents | Sealed with AES-256-GCM as each file is written, when `ATTACHMENT_ENCRYPTION` is on; otherwise the encrypted disk | Measured: the setting, and the count of sealed files |
| Backups | AES-256-GCM, with a key from the server's keyring, when `LGERP_BACKUP_ENCRYPT` is `1`. Restore.bat and Restore-Test.bat open them | Measured: each backup records whether it was encrypted |
| Test and training copies | Made from those backups and masked; the test server needs the same disk encryption | The test install's own checklist |
| Stored passwords and keys | Always sealed with AES-256-GCM | Always on |

In transit, staff and residents reach LGERP over TLS through Start-Secure or the council's reverse proxy.

## The go-live checklist

**Security, Encryption at rest: database, documents and backups** fails until the database disk is recorded as encrypted and the last backup was encrypted, and warns while no backup has been taken. Its detail states each layer in a sentence. Setup writes commented examples of both settings.

Attachment encryption stays a deliberate choice, because a council that loses the keyring with it on loses every document. **Where the off-machine copy of the encryption keyring is**, on the same checklist, covers that.

## Where it lives

| | |
| --- | --- |
| API | `migration/migration.readiness.ts` (`security.encryptionAtRest`), `storage/blob-crypto.ts`, `identity/secret-vault.ts` |
| Scripts | `backup-windows.ps1` (encryption and the record of it), `db/backup-crypt.js`, `setup-windows.ps1`, `local-config.ps1` |
| Tests | `db/cutovertest.js`, `db/blobcrypttest.js` |
