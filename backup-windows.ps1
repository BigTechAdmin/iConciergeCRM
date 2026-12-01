# =============================================================================
# LGERP - back up the database, AND the attachment files if they are not in it.
#
# Why this exists: until now there was NO backup story at all. The runbook told
# a council to configure base backups and WAL archiving, which is correct advice
# addressed to a database administrator who, on a system delivered as a
# double-click .bat file, does not exist. And the blast radius is unusually
# large, because attachments are stored IN the database by default - resident
# photos, certificates and documents are all inside the one thing nothing was
# protecting.
#
# This is deliberately the simplest thing that actually works: pg_dump, which
# already ships with PostgreSQL, into a timestamped file, keeping the last N.
# It is not a substitute for point-in-time recovery on a large council. It IS
# the difference between losing a day and losing everything.
#
#   Backup.bat                     -> .\backups, keeps 14
#   powershell -File backup-windows.ps1 -To D:\lgerp-backups -Keep 30
#
# Put it on a schedule (Task Scheduler, daily, out of hours) and copy the
# folder somewhere off this machine. A backup that only exists on the computer
# that fails is not a backup.
#
# SCHEDULE THIS SCRIPT, NOT Backup.bat. The task action is:
#
#   powershell -ExecutionPolicy Bypass -NoProfile -File "C:\LGERP\backup-windows.ps1"
#
# Backup.bat is written for somebody double-clicking it, so it ends by waiting
# for a keypress. Under a task set to "Run whether user is logged on or not"
# there is no console to press a key at, so it would sit at Running for ever,
# the next night's run would be suppressed as an instance already running, and
# Task Scheduler would never show a failure - no backups at all, and nothing
# saying so. If you would rather schedule the .bat, set LGERP_NONINTERACTIVE=1
# in the task and every LGERP launcher skips that pause. RUNBOOK section 10,
# "After Setup, in order".
#
# -----------------------------------------------------------------------------
# WHEN ATTACHMENTS ARE NOT IN THE DATABASE
# -----------------------------------------------------------------------------
# The header of this script used to say attachments are in the database "by
# default", and every word after it assumed that was still true. It is the
# assumption the whole design rested on: one pg_dump, one pg_restore, and a row
# and its bytes can never disagree because they are the same write.
#
# ATTACHMENT_STORAGE=filesystem or object_store ends that. The database and the
# file store become two systems with two clocks, and a dump of one of them is
# HALF A BACKUP. Nothing about the resulting file looks any different. It is the
# same size trend, the same green tick in Task Scheduler, and the shortfall is
# discovered on the one day it cannot be fixed.
#
# So this script now finds out - from the DATABASE ROWS, not from a settings file
# somebody may have edited since - whether any attachment bytes live outside the
# dump, and it does one of three things:
#
#   1. NOTHING EXTERNAL. Exactly as before. The dump is the whole backup and it
#      is recorded as such. A pilot council sees no change at all.
#
#   2. EXTERNAL, ON A FOLDER THIS MACHINE CAN REACH. The folder is mirrored into
#      <backup folder>\attachments, the dump and the files are recorded as one
#      covered backup, and the caveat below is printed.
#
#   3. EXTERNAL, AND WE CANNOT COPY IT (an S3 bucket, or a share this machine
#      cannot see). The dump still succeeds and is kept - it is a good dump of
#      the database - but the run FAILS with exit code 2 and says exactly what is
#      missing. Pass -AcceptIncomplete once you have arranged to back the store
#      up some other way, and that acknowledgement is recorded with the backup.
#
# EXIT 2 ON A DUMP THAT WORKED IS DELIBERATE. A scheduled task that goes green
# every night while backing up half the data is the exact trap this is here to
# spring. The failure has to be visible at BACKUP time; at restore time it is
# no longer a warning, it is an incident.
#
# THE CAVEAT ON THE MIRROR, AND IT IS A REAL ONE. The dumps rotate - fourteen of
# them - and the attachment mirror does not. There is ONE copy of the files and
# it matches the MOST RECENT dump. Restore last Tuesday's dump against it and
# you get rows pointing at files deleted since, and files nothing references.
# If a council needs attachments recoverable to an arbitrary point in time, that
# is a snapshotting or versioned-storage job on the store itself, and it is the
# price of moving the files out. RUNBOOK section 7.3.
# =============================================================================
param(
  [string]$To = '',
  [int]$Keep = 14,
  # Auto  - copy the attachment folder when we can reach it, refuse when we cannot.
  # Copy  - insist on copying; fail if it cannot be done.
  # Skip  - do not copy (the council backs the store up another way).
  [ValidateSet('Auto','Copy','Skip')]
  [string]$Attachments = 'Auto',
  # Record that somebody has knowingly accepted a dump that does not contain the
  # attachment files, and exit 0. Use it when the store is backed up separately.
  [switch]$AcceptIncomplete,
  # WHICH ENVIRONMENT TO BACK UP. Defaults to local-config.ps1, which is
  # production - so Backup.bat and every scheduled task a council already has
  # behave exactly as they did.
  #
  # refresh-test-windows.ps1 passes this explicitly rather than growing a second
  # pg_dump of its own. A backup path that only the refresh uses is a backup path
  # nobody tests; this one runs at every council every night, with its attachment
  # checks and its "the backup FAILED" handling already proven.
  [string]$ConfigFile = 'local-config.ps1',
  # ENCRYPT THE DUMP (WP18.03, BR-E01). AES-256-GCM, with a key derived from the
  # same keyring that seals the stored credentials, so the dump is unreadable to
  # anybody who has the file but not the keyring. Also switched on, for every
  # scheduled run, by $env:LGERP_BACKUP_ENCRYPT = '1' in local-config.ps1.
  # Restore.bat and Restore-Test.bat open an encrypted dump themselves.
  [switch]$Encrypt
)
$ErrorActionPreference = 'Stop'
# PowerShell 7.4 turned $PSNativeCommandUseErrorActionPreference ON by default,
# which makes a non-zero exit from node, psql, pg_dump or robocopy a TERMINATING
# error under the 'Stop' above. Every friendly `if ($LASTEXITCODE -ne 0) { ... }`
# in this file would then be unreachable: the script would die with a stack trace
# instead of the sentence written for the operator. The .bat launchers all run
# Windows PowerShell 5.1, where this does not arise, but the header of this file
# invites `pwsh` and a council may have it. Turned off so the handling below is
# the handling, on both.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

Write-Host "===================================================" -ForegroundColor Magenta
Write-Host " LGERP - Database backup"                            -ForegroundColor Magenta
Write-Host "===================================================" -ForegroundColor Magenta

if (-not (Test-Path -LiteralPath "$root\$ConfigFile")) {
  Write-Host "`n  $ConfigFile not found. Please run Setup.bat first.`n" -ForegroundColor Red
  exit 1
}
. "$root\$ConfigFile"     # sets $env:DATABASE_URL

if (-not $env:DATABASE_URL) {
  Write-Host "`n  DATABASE_URL is not set in $ConfigFile.`n" -ForegroundColor Red
  exit 1
}

# =============================================================================
# WHICH ENVIRONMENT THIS DUMP IS OF - in the file name, not just in this window.
# =============================================================================
# A council with a production system and a test system beside it ends up with a
# `backups` folder holding dumps of both, and a .dump file is opaque: nothing
# about `lgerp_2026-09-10_020000.dump` says whether it is the council's live
# register or last week's copy.
#
# That ambiguity is dangerous in exactly one direction. The mistake available is
# restoring a TEST dump over PRODUCTION - replacing the live register with a copy
# that is missing every payment, request and rate adjustment since it was taken,
# with no undo and nothing on any screen to say what happened. So the environment
# goes in the name, restore-windows.ps1 reads it, and a test dump aimed at
# production is refused.
#
# Production dumps keep their historic prefix, `lgerp_`, unchanged. Renaming
# those would break every council's existing rotation, retention script and
# off-site copy job - for no safety gain, because production is the default and
# the ambiguity was only ever about the OTHER one.
# HOW THIS LINE IS READ, AND WHY IT IS READ THIS CAREFULLY.
#
# Setup writes `$env:LGERP_ENVIRONMENT = 'test'` and nothing else, but Setup is
# not the only thing that writes it. The API's own refusal message tells a
# council, in as many words, to set LGERP_ENVIRONMENT in local-config.ps1, so the
# line this reads is frequently one a PERSON typed - and the three ways a person
# writes it differently from Setup are all handled here, because the direction
# they fail in is the dangerous one. A TEST install whose environment line this
# cannot read looks exactly like a production install: its dumps get production's
# name, and the refusal in restore-windows.ps1 then has nothing to fire on.
#
#   * DOUBLE QUOTES. "test" is valid PowerShell and identical in effect, so the
#     file works, the API reads the environment correctly from the process, and
#     only this script is left thinking the install is production.
#   * A COMMENTED-OUT EXAMPLE. Matching any line mentioning the name meant the
#     first `# $env:LGERP_ENVIRONMENT = ...` in the file won, so the pattern
#     requires a real assignment at the start of the line.
#   * STRAY WHITESPACE INSIDE THE QUOTES. The API trims before it classifies
#     (apps\api\src\config\environment.ts), so 'production ' IS production to the
#     product. Without the same Trim here the script disagreed with the product
#     it ships with: it named production's own dumps lgerp_production_<stamp>,
#     which the rotation below then never pruned and which restore-windows.ps1
#     then refused to put back over production - a council's real backup,
#     refused, on the one day it is wanted.
$backupEnv = ''
$cfgLine = Select-String -LiteralPath "$root\$ConfigFile" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success) { $backupEnv = $m.Groups[1].Value.Trim().ToLower() }
}
$isProductionBackup = (-not $backupEnv) -or ($backupEnv -in @('production','prod','prd','live'))

# THE NAME THIS SCRIPT WRITES AND THE NAME restore-windows.ps1 READS MUST NEVER
# DISAGREE, because the only thing standing between a test dump and the
# council's live register is restore-windows.ps1 recognising the name.
#
# That refusal parses `lgerp_<environment>_<date>_<time>.dump` with the
# environment restricted to letters, digits and hyphens. Nothing restricted the
# value going IN: LGERP_ENVIRONMENT = 'pre_prod' produced
# `lgerp_pre_prod_2026-09-10_020000.dump`, which that pattern cannot match - so
# the dump read as a production one and the refusal was skipped, silently, on
# exactly the council careful enough to name their environments.
#
# So the value is sanitised to the same alphabet here. The reader has been
# widened as well, to recognise the names older builds already wrote.
$backupEnvSafe = ($backupEnv -replace '[^a-z0-9-]+', '-').Trim('-')
if (-not $isProductionBackup -and -not $backupEnvSafe) { $backupEnvSafe = 'nonproduction' }

if ($isProductionBackup) {
  Write-Host "`n  Environment: PRODUCTION" -ForegroundColor Green
} else {
  Write-Host "`n  Environment: $($backupEnv.ToUpper()) - this is a backup of the COPY, not of the council's live data." -ForegroundColor Yellow
}

# pg_dump is part of PostgreSQL. If it is not on PATH, look where the Windows
# installer puts it rather than making the operator hunt for it.
function Find-PgTool($name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = Get-ChildItem -LiteralPath 'C:\Program Files\PostgreSQL' -Directory -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending |
                ForEach-Object { Join-Path $_.FullName "bin\$name.exe" }
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  return $null
}

$pgDump = Find-PgTool 'pg_dump'
$psql   = Find-PgTool 'psql'
if (-not $pgDump) {
  Write-Host "`n  Could not find pg_dump." -ForegroundColor Red
  Write-Host "  It comes with PostgreSQL - it is usually in a folder like"
  Write-Host "    C:\Program Files\PostgreSQL\16\bin"
  Write-Host "  Add that folder to your PATH and run this again.`n"
  exit 1
}

if (-not $To) { $To = Join-Path $root 'backups' }
if (-not (Test-Path -LiteralPath $To)) { New-Item -ItemType Directory -Path $To | Out-Null }

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
# See the block above: production keeps the historic `lgerp_` name so nothing a
# council has already scripted breaks; a non-production dump is named for what it
# is, and restore-windows.ps1 refuses to put one of those over production.
$file  = if ($isProductionBackup) { Join-Path $To "lgerp_$stamp.dump" }
         else { Join-Path $To "lgerp_$($backupEnvSafe)_$stamp.dump" }

Write-Host "`n  Backing up to:"
Write-Host "    $file"
Write-Host "  This can take a few minutes on a large council. Please wait...`n"

# Custom format (-Fc): compressed, and restorable selectively by pg_restore.
# It is the format restore-windows.ps1 expects.
#
# TWO TABLES ARE DUMPED WITHOUT THEIR DATA, and that is the whole point of a
# retention. A backup is a COPY that outlives the database, so anything the
# system deletes on a short clock is kept for the full backup rotation anyway -
# fourteen dumps here - unless the dump never took it in the first place.
#
#   imports.import_credential holds PLAINTEXT one-time passwords generated by a
#     staff sign-in load. They are deleted by the read that collects them and
#     expire by the clock within the hour. A nightly dump taken between the load
#     and the expiry would keep a live-looking password list for a fortnight,
#     off this machine, in a folder people copy to USB sticks. No sweep inside
#     the database can fix that; only not dumping it can.
#
#   imports.import_chunk holds the RAW TEXT of an uploaded file in 4 MB slices -
#     a customer extract is every resident's name, postal address, email and
#     phone. It is scaffolding: the loader deletes it the moment the rows are
#     staged, and the maintenance sweep clears what a failed parse left behind.
#     It is also among the largest things in a cutover database and is of no use
#     in a restore, because the batch it belongs to has already been parsed.
#
# --exclude-table-data (not --exclude-table) keeps the table DEFINITIONS, so a
# restore produces a working database with both tables present and empty, which
# is exactly the state the system expects to find them in.
& $pgDump --dbname="$env:DATABASE_URL" --format=custom --no-owner --no-privileges `
  --exclude-table-data='imports.import_credential' `
  --exclude-table-data='imports.import_chunk' `
  --file="$file"
if ($LASTEXITCODE -ne 0) {
  Write-Host "`n  The backup FAILED. Nothing was written that you can rely on." -ForegroundColor Red
  Write-Host "  Read the message above - the usual causes are a wrong password"
  Write-Host "  in local-config.ps1, or PostgreSQL not running.`n"
  if (Test-Path -LiteralPath $file) { Remove-Item -Force -LiteralPath $file }
  exit 1
}

$size = [math]::Round((Get-Item -LiteralPath $file).Length / 1MB, 1)
if ($size -le 0.01) {
  Write-Host "`n  The backup file is empty. Treating that as a failure." -ForegroundColor Red
  Remove-Item -Force -LiteralPath $file
  exit 1
}

Write-Host "  Done - $size MB" -ForegroundColor Green

# Encrypt in place when asked. db/backup-crypt.js proves the encrypted copy
# decrypts to the same bytes before the plain copy is replaced, so a failure
# here leaves the plain dump, never nothing.
$encrypted = $false
if ($Encrypt -or $env:LGERP_BACKUP_ENCRYPT -eq '1') {
  Write-Host "  Encrypting the backup..."
  & node (Join-Path $PSScriptRoot 'db\backup-crypt.js') encrypt "$file"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "`n  The backup could NOT be encrypted, so it has been kept unencrypted." -ForegroundColor Red
    Write-Host "  Read the message above. Treat this file as holding the council's data in the clear.`n" -ForegroundColor Red
  } else {
    $encrypted = $true
    Write-Host "  Encrypted. It opens only with the keyring on this machine, so keep a copy of the keyring somewhere separate." -ForegroundColor Green
  }
}

# =============================================================================
# IS THIS THE WHOLE BACKUP?
#
# Asked of the ROWS, never of a settings file. ATTACHMENT_STORAGE says where the
# NEXT upload will go; the rows say where the council's files actually are, and
# those two disagree exactly when it matters - somebody edited the setting last
# month, somebody switched it back, somebody ran half a relocation. A backup that
# reports coverage has to report the truth about the bytes, not the intent in a
# config file.
# =============================================================================
$extFiles   = $null      # $null = we could not find out
$extKinds   = ''
$attCovered = $null
$attLocation = ''
$attNote    = ''

if (-not $psql) {
  Write-Host "  (psql was not found, so this backup could not check whether the attachment" -ForegroundColor DarkYellow
  Write-Host "   files are inside it. If you have set ATTACHMENT_STORAGE, this dump may not" -ForegroundColor DarkYellow
  Write-Host "   be a complete backup - see RUNBOOK section 7.3.)" -ForegroundColor DarkYellow
} else {
  $countSql = @'
SELECT (SELECT count(*) FROM property.sr_attachment    WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.attachment       WHERE storage <> 'database' AND storage_path IS NOT NULL)
     + (SELECT count(*) FROM property.hr_document      WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.waste_attachment WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.kb_attachment    WHERE storage <> 'database' AND storage_key IS NOT NULL)
     + (SELECT count(*) FROM property.venue_booking    WHERE insurance_storage <> 'database' AND insurance_storage_key IS NOT NULL);
'@
  # Wrapped, because `2>&1` on a native command while $ErrorActionPreference is
  # 'Stop' makes any line psql writes to stderr a TERMINATING error in Windows
  # PowerShell 5.1 - which is what every .bat here launches. Without the catch,
  # the "could not check" handling three lines below can never run: the script
  # dies instead, after the dump, with a PowerShell stack trace rather than a
  # sentence about attachments.
  $out = ''
  try { $out = & $psql --dbname="$env:DATABASE_URL" -t -A -v ON_ERROR_STOP=1 -c $countSql 2>&1 }
  catch { $out = "$_" }
  if ($LASTEXITCODE -eq 0) {
    $n = 0
    if ([int]::TryParse(("$out").Trim(), [ref]$n)) { $extFiles = $n }
  } else {
    # An older database that has not run migration 0212 yet cannot have any
    # external files, because the columns that would record them do not exist.
    if ("$out" -match 'does not exist') { $extFiles = 0 }
    else {
      Write-Host "  (Could not check where the attachment files are: $out)" -ForegroundColor DarkYellow
    }
  }
  if ($extFiles -gt 0) {
    $kindSql = @'
SELECT string_agg(DISTINCT k, ',') FROM (
  SELECT storage AS k FROM property.sr_attachment    WHERE storage <> 'database'
  UNION SELECT storage FROM property.attachment       WHERE storage <> 'database'
  UNION SELECT storage FROM property.hr_document      WHERE storage <> 'database'
  UNION SELECT storage FROM property.waste_attachment WHERE storage <> 'database'
  UNION SELECT storage FROM property.kb_attachment    WHERE storage <> 'database'
  UNION SELECT insurance_storage FROM property.venue_booking WHERE insurance_storage <> 'database'
) x;
'@
    $k = ''
    try { $k = & $psql --dbname="$env:DATABASE_URL" -t -A -v ON_ERROR_STOP=1 -c $kindSql 2>&1 }
    catch { $k = '' }   # same 5.1 trap as above
    if ($LASTEXITCODE -eq 0) { $extKinds = ("$k").Trim() }
  }
}

if ($extFiles -eq 0) {
  # The unchanged world, and the one almost every council is in.
  $attCovered = $true
  $attLocation = 'database'
  Write-Host "  Attachments are inside this dump (they are stored in the database)." -ForegroundColor Green
}
elseif ($extFiles -gt 0) {
  # NO LINUX FALLBACK PATH. This used to fall back to /var/lib/lgerp/attachments
  # when ATTACHMENT_DIR was not set, which on Windows resolves to C:\var\lib\...
  # - a folder nobody has ever created. Test-Path said no, the copy was refused,
  # and the operator was told their attachments were missing from a folder with
  # a Unix path in the middle of a Windows message. The likeliest way to arrive
  # there is a re-run of Setup, which rewrites local-config.ps1 and, before the
  # carry-forward in setup-windows.ps1, took ATTACHMENT_DIR with it. So the
  # message points at THAT file rather than at an invented folder. It still
  # points there now that Setup preserves the line: an install set up by an
  # older build has already lost it, and that is the install this fires on.
  $dir = "$env:ATTACHMENT_DIR"
  $canCopy = ($extKinds -eq 'filesystem') -and $dir -and (Test-Path -LiteralPath $dir)
  $attLocation = "$extKinds"
  if ($extKinds -eq 'filesystem') {
    if ($dir) { $attLocation = "filesystem: $dir" }
    else      { $attLocation = 'filesystem, but ATTACHMENT_DIR is not set' }
  }
  if (($extKinds -eq 'filesystem') -and (-not $dir)) {
    Write-Host ""
    Write-Host "  ATTACHMENT_DIR is not set, so this script does not know which folder" -ForegroundColor Yellow
    Write-Host "  the attachment files are in and cannot copy them."                    -ForegroundColor Yellow
    Write-Host "  Check local-config.ps1 for the line. Setup now carries a hand-added"  -ForegroundColor Yellow
    Write-Host "  setting across when it rewrites that file, and prints anything it"    -ForegroundColor Yellow
    Write-Host "  could not carry - but a Setup run from an older build did not, so"    -ForegroundColor Yellow
    Write-Host "  on an install that predates that the line may simply be gone."        -ForegroundColor Yellow
  }

  Write-Host ""
  Write-Host "  ------------------------------------------------------------" -ForegroundColor Yellow
  Write-Host "   $extFiles attachment file(s) are NOT in this dump."          -ForegroundColor Yellow
  Write-Host "   They are stored outside the database ($attLocation)."        -ForegroundColor Yellow
  Write-Host "  ------------------------------------------------------------" -ForegroundColor Yellow

  if ($Attachments -eq 'Skip') {
    $attCovered = $false
    $attNote = 'attachment copy skipped by -Attachments Skip'
  }
  elseif (-not $canCopy) {
    $attCovered = $false
    if ($Attachments -eq 'Copy') {
      Write-Host "`n  -Attachments Copy was asked for, but the store cannot be copied from here." -ForegroundColor Red
      if ($extKinds -ne 'filesystem') {
        Write-Host "  It is object storage. Back up the bucket with its own tooling (versioning," -ForegroundColor Red
        Write-Host "  lifecycle rules, or a scheduled sync), not with this script." -ForegroundColor Red
      } else {
        Write-Host "  ATTACHMENT_DIR is '$dir', which this machine cannot see." -ForegroundColor Red
      }
    }
    $attNote = 'the attachment store could not be copied from this machine'
  }
  else {
    # A folder we can reach. Mirror it beside the dumps.
    $attDst = Join-Path $To 'attachments'
    Write-Host "`n  Copying the attachment folder into the backup:"
    Write-Host "    $dir"
    Write-Host "    -> $attDst"
    Write-Host "  On a large council this is the slow part. Please wait...`n"
    if (-not (Test-Path -LiteralPath $attDst)) { New-Item -ItemType Directory -Path $attDst | Out-Null }
    # /MIR makes the copy MATCH the store - including removing files the store no
    # longer has. That is what makes it a faithful picture of "now" and exactly
    # what stops it being a history; see the caveat in the header.
    & robocopy $dir $attDst /MIR /R:2 /W:5 /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    # robocopy: 0-7 are success (0 = nothing to do, 1 = files copied, 2/4 = extras
    # or mismatches). 8 and above are real failures.
    if ($rc -ge 8) {
      $attCovered = $false
      $attNote = "robocopy failed with exit code $rc"
      Write-Host "  The attachment copy FAILED (robocopy exit code $rc)." -ForegroundColor Red
    } else {
      $attCovered = $true
      $copied = (Get-ChildItem -LiteralPath $attDst -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count
      Write-Host "  Copied - $copied file(s) in $attDst" -ForegroundColor Green
      Write-Host "  NOTE: there is ONE copy of these files and it matches the NEWEST dump." -ForegroundColor DarkYellow
      Write-Host "        Restoring an older dump against it will not line up. RUNBOOK 7.3." -ForegroundColor DarkYellow
      $attNote = "mirrored $copied file(s) from $dir"
    }
  }
}
else {
  # "WE COULD NOT TELL" IS NOT "IT IS SAFE".
  #
  # $extFiles is still $null, which is the value it starts at and means the
  # coverage question was never answered. Two paths arrive here: psql was not
  # found, and the coverage query failed for a reason other than "does not
  # exist" - a permission denied, a dropped connection, a statement timeout.
  #
  # Without this branch NEITHER of the two tests above fired ($null -eq 0 is
  # False and $null -gt 0 is False), $attCovered stayed $null, the exit-2 test
  # further down compares $false against $null and is also False, and the script
  # fell off the end with EXIT 0. A scheduled task went green every night while
  # backing up half the data, last-backup.json recorded attachmentsCovered as
  # null and platform.backup_run.attachments_covered went in as NULL, so the
  # API's watchdog could not go red either. That is the exact trap the header of
  # this file says it exists to spring, sprung on us.
  #
  # So an unanswered question is recorded as NOT COVERED and takes the exit-2
  # path. -AcceptIncomplete is still the way to say "I know, it is handled
  # elsewhere". restore-windows.ps1 has said the same thing in the same shape
  # for as long as it has existed.
  $attCovered = $false
  $attLocation = 'unknown'
  $attNote = 'could not determine whether the attachment files are inside this dump'
  Write-Host ""
  Write-Host "  This backup could not find out whether the council's attachment files are" -ForegroundColor Yellow
  Write-Host "  inside the dump or outside it. That is not the same as finding out they"   -ForegroundColor Yellow
  Write-Host "  are inside it, so it is reported as an incomplete backup rather than a"    -ForegroundColor Yellow
  Write-Host "  successful one."                                                           -ForegroundColor Yellow
}

# =============================================================================
# THE ONE FILE THAT IS NOT IN THIS BACKUP, AND MUST NOT BE PUT IN IT.
# =============================================================================
# Everything above is about the DATABASE and the attachment bytes. There is a
# third thing, it is 300 bytes long, and until now this script did not mention it
# in any form: the encryption keyring,
#
#     %PROGRAMDATA%\LGERP\secret-keyring.json
#
# It holds the key that seals the five stored credentials (the mail password, the
# single sign-on client secret, the AI provider key, the Web Push private key and
# every staff second-factor seed) and, where a council has switched
# ATTACHMENT_ENCRYPTION on, the bytes of every attachment as well. It lives
# outside the database on purpose - that single fact is what makes a stolen dump
# a file full of ciphertext rather than a file full of secrets - so pg_dump
# cannot see it and nothing above has ever copied it.
#
# THE FAILURE THIS PREVENTS IS COMPLETELY ORDINARY. The C: drive fails. The
# council builds a new box, installs PostgreSQL, restores last night's dump out
# of .\backups, and every row is there. Every encrypted attachment is then
# unreadable - not locked, GONE, because the key that opened them was on the disk
# that died and was never in the folder anybody thought of as "the backup".
#
# WE DO NOT COPY IT INTO .\backups, AND THE NEXT PERSON TO READ THIS WILL WANT
# TO. Do not. The keyring beside the dumps is the key taped to the lock: one USB
# stick, one emailed backup folder, one consultant's laptop, and the attacker has
# both halves. That single separation is the whole control, and copying the file
# here would undo it silently while looking like an improvement. What this script
# does instead is NAME the file, record its fingerprint so a restore can prove it
# has the right one, and say plainly that copying it somewhere else is a job only
# a person can do. RUNBOOK section 7.1.
#
# WHAT A FINGERPRINT IS HERE, AND WHY IT IS THIS ONE. It is the key id the
# product itself derives: the first 12 hex characters of
# SHA-256("lgerp-secret-key-id" + the key bytes). Three reasons for that choice
# rather than, say, a hash of the file:
#
#   * It discloses nothing. It is a one-way hash with a domain-separation string
#     in front of it, over a 256-bit random key, so writing it into
#     last-backup.json - a file that travels with the dumps - gives an attacker
#     who reads it exactly nothing.
#   * It is the SAME value the product already uses. Every sealed value carries
#     it (`lgs1.<key id>....`), the secrets screen prints it as "Key fingerprint",
#     and platform.attachment_encryption_state stores it. So a council restoring
#     onto new hardware can compare the id in last-backup.json with the one the
#     running server reports and know, before they trust it, whether this is the
#     right keyring.
#   * It survives things a file hash does not. The keyring is a LIST that gains a
#     key on every rotation and is rewritten whole; a hash of the bytes would
#     simply say "different" and leave nobody any wiser. A list of key ids says
#     which keys are present, so an operator can see that the copy in the safe
#     still holds the key that sealed last year's documents.
# =============================================================================
function Get-KeyringPath {
  # Mirrors SecretVault.defaultKeyringPath() in apps\api\src\identity\secret-vault.ts.
  # An explicit LGERP_SECRET_KEY_FILE wins, exactly as it does there, because a
  # council that moved the keyring must be told about the file they actually have.
  if ("$env:LGERP_SECRET_KEY_FILE".Trim()) { return "$env:LGERP_SECRET_KEY_FILE".Trim() }
  $base = @("$env:PROGRAMDATA", "$env:ALLUSERSPROFILE", "$env:LOCALAPPDATA") |
          Where-Object { $_ } | Select-Object -First 1
  if ($base) { return (Join-Path $base 'LGERP\secret-keyring.json') }
  # Not Windows, which on a council PC never happens and on the build machine
  # always does. The POSIX branch of the same function.
  if ("$env:HOME") { return (Join-Path "$env:HOME" '.lgerp/secret-keyring.json') }
  return $null
}

# One key's fingerprint, derived the way the product derives it. Returns '' when
# the material cannot be read, so the caller can fall back to the id recorded in
# the file rather than printing nothing.
function Get-KeyFingerprint([string] $Material) {
  $s = "$Material".Trim()
  if (-not $s) { return '' }
  $bytes = $null
  if ($s -match '^[0-9a-fA-F]{64}$') {
    $bytes = New-Object byte[] 32
    for ($i = 0; $i -lt 32; $i++) { $bytes[$i] = [Convert]::ToByte($s.Substring($i * 2, 2), 16) }
  } else {
    # base64 or base64url, with or without padding, because parseKeyMaterial in
    # the product accepts all of those and a hand-rebuilt keyring will use one.
    $b64 = $s.Replace('-', '+').Replace('_', '/')
    switch ($b64.Length % 4) { 2 { $b64 += '==' } 3 { $b64 += '=' } }
    try { $bytes = [Convert]::FromBase64String($b64) } catch { return '' }
  }
  if ($null -eq $bytes -or $bytes.Length -ne 32) { return '' }
  $prefix = [System.Text.Encoding]::UTF8.GetBytes('lgerp-secret-key-id')
  $buf = New-Object byte[] ($prefix.Length + $bytes.Length)
  [Array]::Copy($prefix, 0, $buf, 0, $prefix.Length)
  [Array]::Copy($bytes, 0, $buf, $prefix.Length, $bytes.Length)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $hash = $sha.ComputeHash($buf) } finally { $sha.Dispose() }
  return ((-join ($hash | ForEach-Object { $_.ToString('x2') })).Substring(0, 12))
}

# Every fingerprint in the keyring, in the order the file holds them, which is
# the order the product uses: the FIRST key is the active one.
function Read-KeyringFingerprints([string] $Path) {
  $found = $false; $ids = @(); $note = ''
  if (-not $Path) {
    $note = 'this machine reports no ProgramData folder, so the keyring path could not be worked out'
  } elseif (Test-Path -LiteralPath $Path) {
    $found = $true
    try {
      $kr = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
      foreach ($k in @($kr.keys)) {
        $fp = Get-KeyFingerprint $k.key
        # A file somebody rebuilt by hand may carry an id and material that do
        # not agree. The RECOMPUTED one is the truth - it is what the running
        # server will derive - so it wins, and the recorded one is only a
        # fallback for material this script could not read.
        if (-not $fp) { $fp = "$($k.id) (recorded, not verified)" }
        $ids += $fp
      }
      if (-not $ids.Count) { $note = 'the keyring file holds no keys' }
    } catch {
      $note = "the keyring file could not be read ($($_.Exception.Message))"
    }
  } else {
    $note = 'no keyring file exists at that path yet'
  }
  return [pscustomobject]@{ Found = $found; Ids = $ids; Note = $note }
}

$keyringPath   = Get-KeyringPath
$keyring       = Read-KeyringFingerprints $keyringPath
$keyringFound  = $keyring.Found
$keyringIds    = @($keyring.Ids)
$keyringNote   = $keyring.Note

Write-Host ""
Write-Host "  ------------------------------------------------------------"
Write-Host "   THE ENCRYPTION KEYRING IS NOT IN THIS BACKUP, ON PURPOSE."
Write-Host "     $(if ($keyringPath) { $keyringPath } else { '(path unknown)' })"
if ($keyringFound -and $keyringIds.Count) {
  Write-Host "     $($keyringIds.Count) key(s); fingerprints: $($keyringIds -join ', ')"
  Write-Host "     Active key (the one new values are sealed with): $($keyringIds[0])"
  Write-Host "   Copy that ONE file somewhere safe, and somewhere OTHER than"
  Write-Host "   these dumps. Without it a restored database cannot decrypt the"
  Write-Host "   mail password, the single sign-on secret or any staff"
  Write-Host "   second-factor seed - and if ATTACHMENT_ENCRYPTION is on, every"
  Write-Host "   attachment is gone for good. RUNBOOK section 7.1."
} else {
  # Not a failure and not exit 2. No keyring means nothing has been sealed with
  # one yet, so there is nothing here that a restore would be unable to read.
  # What there IS is a council who will be handed one silently the first time
  # they save a mail password, so they are told now rather than then.
  Write-Host "   NOT FOUND: $keyringNote." -ForegroundColor Yellow
  Write-Host "   Nothing is wrong with this backup. The keyring is created the" -ForegroundColor Yellow
  Write-Host "   first time LGERP stores a secret (mail password, single sign-on," -ForegroundColor Yellow
  Write-Host "   a staff second factor), and from that moment it is the one file" -ForegroundColor Yellow
  Write-Host "   a database restore cannot do without. Run this backup again"     -ForegroundColor Yellow
  Write-Host "   after that and it will name the file and its fingerprint."       -ForegroundColor Yellow
  if ($env:LGERP_SECRET_KEY) {
    Write-Host "   LGERP_SECRET_KEY is set, so the active key is in this council's" -ForegroundColor Yellow
    Write-Host "   own configuration rather than in a keyring file. Whatever holds" -ForegroundColor Yellow
    Write-Host "   that value is what has to be backed up instead."                 -ForegroundColor Yellow
  }
}
Write-Host "   Do NOT copy it into this backup folder: the key beside the"
Write-Host "   ciphertext is the key taped to the lock."
Write-Host "  ------------------------------------------------------------"

# =============================================================================
# RECORD THAT THIS HAPPENED.
#
# Until now nothing did, and that is the most expensive gap in the whole system:
# a scheduled backup that silently stops running in March is discovered in May,
# by the person who needs it. The dump itself is no help - a folder of files
# that stopped changing looks exactly like a folder of files nobody looked at.
#
# So a successful backup writes itself down in TWO places, because the whole
# point is not to depend on one thing working:
#
#   1. platform.backup_run in the database, which is what the API's watchdog
#      reads. It alerts (and the System Health screen goes red) when the most
#      recent success is older than WATCHDOG_BACKUP_MAX_HOURS.
#   2. last-backup.json beside the dumps - readable by a person with Notepad,
#      and read by the API as a second witness when BACKUP_DIR is configured.
#
# Both are written only AFTER the dump succeeded and was found to be non-empty,
# so a row here always means a real file with real bytes in it.
#
# Neither failure can fail the backup. A backup that worked must never report
# failure because the bookkeeping afterwards did not - that would train people
# to ignore the message.
# =============================================================================
$stampIso = (Get-Date).ToString('o')
$sizeBytes = (Get-Item -LiteralPath $file).Length
$leafName  = Split-Path -Leaf $file

# (2) The sidecar file first: it needs nothing but the disk we just wrote to.
try {
  $record = [ordered]@{
    finishedAt = $stampIso
    status     = 'success'
    fileName   = $leafName
    sizeBytes  = $sizeBytes
    host       = $env:COMPUTERNAME
    keep       = $Keep
    # WHERE THE ATTACHMENTS WERE, recorded with the backup rather than left to be
    # reconstructed from memory. A restore months from now onto a different
    # machine has to be able to answer "what else do I need?" from the backup
    # folder alone - and by then the person who set ATTACHMENT_STORAGE has very
    # likely left. 'attachmentsCovered = false' is the sentence that matters:
    # this dump is not enough on its own.
    attachmentStorage   = $(if ($extFiles -eq 0) { 'database' } elseif ($extKinds) { $extKinds } else { 'unknown' })
    attachmentLocation  = $attLocation
    externalFiles       = $extFiles
    attachmentsCovered  = $attCovered
    attachmentNote      = $attNote
    acceptedIncomplete  = [bool]$AcceptIncomplete
    # THE KEYRING, WRITTEN DOWN WITH THE BACKUP AND NOT COPIED INTO IT.
    #
    # Same reasoning as attachmentsCovered above: a restore months from now, onto
    # a different machine, has to be able to answer "what else do I need?" from
    # the backup folder alone. `keyringPath` says where the missing file was;
    # `keyringKeyIds` lets whoever finds a keyring PROVE it is the right one by
    # comparing fingerprints with the server, instead of restoring and hoping.
    # These are fingerprints, never key material - see the block above.
    keyringPath         = $keyringPath
    keyringInBackup     = $false
    keyringFound        = $keyringFound
    keyringKeyCount     = $keyringIds.Count
    keyringKeyIds       = $keyringIds
    keyringActiveKeyId  = $(if ($keyringIds.Count) { $keyringIds[0] } else { $null })
    keyringNote         = $(if ($keyringNote) { $keyringNote } else { 'the keyring is deliberately not copied into this folder; keep a copy somewhere separate' })
  }
  $record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $To 'last-backup.json') -Encoding UTF8
} catch {
  Write-Host "  (Could not write last-backup.json: $($_.Exception.Message))" -ForegroundColor DarkYellow
}

# (1) The database record. psql ships with PostgreSQL in the same folder as
# pg_dump, so if we got this far it is almost certainly there. It was located
# before the dump, because the coverage question above needed it too.
if (-not $psql) {
  Write-Host "  (psql was not found, so this backup could not be recorded in the database." -ForegroundColor DarkYellow
  Write-Host "   The backup itself is fine; System Health just will not know about it.)" -ForegroundColor DarkYellow
} else {
  # Values are quoted with dollar-quoting so a file name or host name can never
  # be read as SQL. They are ours, not user input, but this costs nothing.
  # Coverage travels with the row so the API's watchdog can go red on a backup
  # that ran and is not enough - "the dump succeeded" and "we can restore" stopped
  # being the same sentence the moment attachments left the database.
  $sqlStorage  = if ($extFiles -eq 0) { 'database' } elseif ($extKinds) { $extKinds } else { 'unknown' }
  $sqlExternal = if ($null -eq $extFiles) { 'NULL' } else { "$extFiles" }
  $sqlCovered  = if ($null -eq $attCovered) { 'NULL' } elseif ($attCovered) { 'true' } else { 'false' }
  $sqlNote     = 'backup-windows.ps1'
  if ($encrypted) { $sqlNote = 'backup-windows.ps1; encrypted (AES-256-GCM)' }
  if ($attNote) { $sqlNote = "$sqlNote; $attNote" }
  if ($AcceptIncomplete -and $false -eq $attCovered) { $sqlNote = "$sqlNote; operator accepted an incomplete backup (-AcceptIncomplete)" }
  $sql = @"
INSERT INTO platform.backup_run (finished_at, status, file_name, size_bytes, host, note,
                                 attachment_storage, attachment_location, external_files, attachments_covered)
VALUES (`$rec`$$stampIso`$rec`$::timestamptz, 'success', `$rec`$$leafName`$rec`$, $sizeBytes,
        `$rec`$$env:COMPUTERNAME`$rec`$, `$rec`$$sqlNote`$rec`$,
        `$rec`$$sqlStorage`$rec`$, `$rec`$$attLocation`$rec`$, $sqlExternal, $sqlCovered);
"@
  $out = & $psql --dbname="$env:DATABASE_URL" -v ON_ERROR_STOP=1 -q -c $sql 2>&1
  if ($LASTEXITCODE -ne 0) {
    Write-Host "  (Could not record this backup in the database:" -ForegroundColor DarkYellow
    Write-Host "   $out" -ForegroundColor DarkYellow
    Write-Host "   The backup itself is fine. If the message mentions" -ForegroundColor DarkYellow
    Write-Host "   'relation platform.backup_run does not exist', start LGERP once" -ForegroundColor DarkYellow
    Write-Host "   so the database upgrade runs, then take another backup.)" -ForegroundColor DarkYellow
  } else {
    Write-Host "  Recorded in System Health." -ForegroundColor Green
  }
}

# Keep the last N. Old backups are removed AFTER the new one succeeded, never
# before, so a failed backup can never leave you with fewer than you had.
# Each environment rotates its OWN dumps and only its own.
#
# `lgerp_*.dump` matches `lgerp_test_2026-....dump` too, so a bare filter would let
# a busy test environment's backups push the council's PRODUCTION dumps off the
# end of the fourteen - silently, and only noticed on the day one is needed. The
# production filter therefore excludes anything with an environment in its name,
# and a test run only ever touches its own prefix.
$old = if ($isProductionBackup) {
  Get-ChildItem -LiteralPath $To -Filter 'lgerp_*.dump' |
    Where-Object { $_.Name -match '^lgerp_\d{4}-\d{2}-\d{2}_\d{6}\.dump$' } |
    Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
} else {
  Get-ChildItem -LiteralPath $To -Filter "lgerp_$($backupEnvSafe)_*.dump" |
    Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
}
foreach ($o in $old) { Remove-Item -Force -LiteralPath $o.FullName; Write-Host "  Removed old backup: $($o.Name)" }

Write-Host "`n  ------------------------------------------------------------"
Write-Host "   Copy this folder somewhere OFF this computer."
Write-Host "   A backup that only exists on the machine that fails is not a backup."
# Said again, last, because the block above scrolls past on a big council and
# this is the sentence that decides whether the restore works.
Write-Host "   Copy the keyring too, to a DIFFERENT place:"
Write-Host "     $(if ($keyringPath) { $keyringPath } else { '(path unknown - see above)' })"
Write-Host "   To restore one:  Restore.bat"
Write-Host "  ------------------------------------------------------------`n"

# =============================================================================
# THE HONEST EXIT CODE.
#
# The dump above worked and is worth keeping - it is a good backup OF THE
# DATABASE. But if the council's photographs, certificates and documents are not
# in it and were not copied, then "the backup ran" is not the same statement as
# "we can restore", and a scheduled task that reports success would be teaching
# somebody the wrong thing every night for a year.
#
# So: exit 2. Distinct from exit 1 (the dump itself failed) so a monitoring
# system can tell the two apart, and loud enough that Task Scheduler shows it.
# -AcceptIncomplete is the way to say "yes, I know, the bucket is backed up
# separately" - and that acknowledgement is recorded with the backup, not just
# with the person who typed it.
# =============================================================================
if ($false -eq $attCovered) {
  Write-Host "  ============================================================" -ForegroundColor Red
  Write-Host "   THIS IS NOT A COMPLETE BACKUP."                              -ForegroundColor Red
  Write-Host "   The database dump is fine and has been kept:"                -ForegroundColor Red
  Write-Host "     $file"
  if ($null -eq $extFiles) {
    # The unanswered case. Saying "0 attachment file(s) live outside it" here
    # would be worse than saying nothing, because it reads as a measurement.
    Write-Host "   But whether the council's attachment files are inside it could NOT" -ForegroundColor Red
    Write-Host "   be determined$(if ($attNote) { " - $attNote" })."                   -ForegroundColor Red
    Write-Host ""
    Write-Host "   If they are outside it, restoring this dump on its own would give"  -ForegroundColor Red
    Write-Host "   you rows pointing at photographs and documents that are not there."  -ForegroundColor Red
    Write-Host "   Nobody can say whether that is the case, which is why this is not"   -ForegroundColor Red
    Write-Host "   being reported as a successful backup."                              -ForegroundColor Red
  } else {
    Write-Host "   But $extFiles attachment file(s) live outside it ($attLocation)"  -ForegroundColor Red
    Write-Host "   and were not copied$(if ($attNote) { " - $attNote" })."      -ForegroundColor Red
    Write-Host ""
    Write-Host "   Restoring this dump on its own would give you rows pointing"  -ForegroundColor Red
    Write-Host "   at photographs and documents that are not there."             -ForegroundColor Red
  }
  Write-Host ""
  Write-Host "   Do ONE of these:"                                             -ForegroundColor Yellow
  Write-Host "     * back the attachment store up on the same schedule, then"  -ForegroundColor Yellow
  Write-Host "       run this with -AcceptIncomplete so it stops failing;"     -ForegroundColor Yellow
  Write-Host "     * point ATTACHMENT_DIR at a folder this machine can reach"  -ForegroundColor Yellow
  Write-Host "       and re-run, and this script will copy it;"                -ForegroundColor Yellow
  Write-Host "     * move the attachments back into the database from"         -ForegroundColor Yellow
  Write-Host "       Administration - Attachment storage, and one file is the" -ForegroundColor Yellow
  Write-Host "       whole backup again."                                      -ForegroundColor Yellow
  Write-Host "   RUNBOOK section 7.3."                                         -ForegroundColor Yellow
  Write-Host "  ============================================================`n" -ForegroundColor Red
  if (-not $AcceptIncomplete) { exit 2 }
  Write-Host "  (-AcceptIncomplete was given, so this run is reported as successful." -ForegroundColor DarkYellow
  Write-Host "   The gap is recorded with the backup either way.)`n" -ForegroundColor DarkYellow
}
