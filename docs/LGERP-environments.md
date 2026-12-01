# LGERP, three environments

Requirements list v0.1, Release 1, module M03, WP18.02. Delivered in build `m05-2026-11-01a`.

A council runs up to three installs of LGERP on its own machines, side by side, and all three can be open at once.

| | Production | Test | Training |
| --- | --- | --- | --- |
| Set up with | `Setup.bat` | `Setup-Test.bat` | `Setup-Training.bat` |
| Started with | `Start.bat` | `Start-Test.bat` | `Start-Training.bat` |
| Resident app | `Start-Resident-App.bat` | `Start-Resident-App-Test.bat` | `Start-Resident-App-Training.bat` |
| Refreshed with | | `Refresh-Test.bat` | `Refresh-Training.bat` |
| Settings file | `local-config.ps1` | `local-config-test.ps1` | `local-config-training.ps1` |
| Database | `LGERP` | `LGERP_TEST` | `LGERP_TRAINING` |
| API, staff website, resident app | 3000, 5173, 8081 | 3100, 5273, 8181 | 3200, 5373, 8281 |

Test is for rehearsing upgrades, rates runs and notification campaigns. Training is for a training room, or for patch and integration testing while the test environment is holding a rehearsal.

## What protects test and training

Both are protected in exactly the same way:

- **Nothing leaves.** No email, text message, push alert or payment gateway call reaches anybody. It is blocked at the network by the server, not by a setting on a screen. Everything that would have been sent is counted under System Health.
- **The band.** A band across the top of every staff and resident screen names the environment and cannot be closed. It also says when the copy was taken, and at which point in the year.
- **The stamp.** Each database records what it is. The server sends nothing unless its own settings and its database both say production, so a server pointed at the wrong database is caught either way round.

## Refreshing from production

`Refresh-Test.bat` and `Refresh-Training.bat` copy production into the test or training database. They:

1. check that the source is stamped production and the target is not, and refuse otherwise;
2. take the same backup `Backup.bat` takes;
3. restore it into the target and stamp the copy as test or training;
4. keep or scramble residents' email addresses and mobile numbers, and mask names, addresses, tax file numbers, bank details and licence numbers, as chosen;
5. record the refresh: when, from which backup, what was done with contact details, and the point in the year.

### The point in the year

A council refreshes at the moments it needs to rehearse. Say which with `-Point`:

| `-Point` | When to use it | What it lets the council rehearse |
| --- | --- | --- |
| `YearEnd` | After the financial year is closed | The financial statements, the audit file, the first month of the new year |
| `RateStrike` | After the levy is struck | Notices, instalments, BPAY files, the first reminder run |
| `Revaluation` | After a valuation file is loaded | Categorisation, the rate model, objections |
| `AsNeeded` | Any other time (the default) | Anything |

For example:

```
Refresh-Test.bat -Point RateStrike -Contacts Keep
Refresh-Training.bat -Point YearEnd -Contacts Scramble
```

The band on the copy then reads, for example, "Copied from production on 1 July 2027, at year end."

**Contact details for training.** A training room usually holds people who are not yet entitled to see the council's contact register, so `-Contacts Scramble` is the usual choice for training.

### On a schedule

Both refresh scripts run unattended when `-Contacts` is given. A council that wants test refreshed every week adds a scheduled task running `Refresh-Test.bat -Contacts Keep` with `LGERP_NONINTERACTIVE=1`. The year end, rate strike and revaluation refreshes are run by hand at those points, because those dates move from year to year.

## Where it lives

| | |
| --- | --- |
| Migration | `0337_refresh_points.sql` (the point in the year on each refresh) |
| Scripts | `setup-windows.ps1 -Training`, `refresh-test-windows.ps1 -Target Training -Point ...`, `start-training-windows.ps1`, `start-resident-app-training-windows.ps1` |
| API | `config/environment.service.ts` (the sentence on the band) |
| Tests | `db/environmenttest.js` |
