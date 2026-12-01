# =============================================================================
# LGERP - roll back an upgrade.
#
# Double-click Rollback.bat to run this, from the NEW folder (the one you
# upgraded into). It reads upgrade-state.json, which Upgrade.bat wrote before it
# changed anything.
#
#   Rollback.bat
#   Rollback.bat -State D:\LGERP-new\upgrade-state.json
#
# -----------------------------------------------------------------------------
# WHY A ROLLBACK IS TWO THINGS, NOT ONE
#
# Migrations in this product are FORWARD-ONLY. db\run.js applies
# db\migrations\*.sql in filename order and records each one in
# public.schema_migrations; there is no down-migration, no `revert` command and
# no file that undoes a change. (`run.js reset` is not a rollback - it drops
# every schema and re-creates them empty.)
#
# So going back to the old build means BOTH of these, together:
#
#   1. restore the database from the backup Upgrade.bat took before it started,
#      and
#   2. run the OLD folder's code against it.
#
# Doing only (2) leaves the old build looking at a schema from the future.
# Doing only (1) leaves the new build looking at a schema from the past.
# This script does both, in that order.
#
# WHAT YOU LOSE. Everything recorded since the backup: requests lodged, bookings
# made, payments receipted, minutes edited. That is the cost of a rollback and
# there is no version of it that does not have that cost. If the upgrade has been
# live for a working day, think hard before choosing this over fixing forward.
#
# WHAT YOU DO NOT LOSE. The keyring (%PROGRAMDATA%\LGERP\secret-keyring.json) is
# outside both folders, is not part of the database backup, and is not touched by
# this script or by Upgrade.bat. If you rotated the key after upgrading, the
# rotation kept the previous key, so a restored older database still decrypts.
# =============================================================================
param(
  [string]$State = ''
)
$ErrorActionPreference = 'Stop'

# Every address these scripts contact is on this machine, and Windows PowerShell
# 5.1 would otherwise run each one through the system proxy (including a WPAD
# lookup that nothing answers) and draw a progress bar that costs more than the
# request. Together those turned a health check into tens of seconds. The full
# explanation is at the top of start-windows.ps1. Process-scoped: this dies with
# the script and changes nothing the operator has configured.
try { [System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy } catch { }
$ProgressPreference = 'SilentlyContinue'

# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

function Say($t)  { Write-Host $t }
function Head($t) { Write-Host ''; Write-Host $t -ForegroundColor Magenta }
function Good($t) { Write-Host $t -ForegroundColor Green }
function Warn($t) { Write-Host $t -ForegroundColor Yellow }
function Bad($t)  { Write-Host $t -ForegroundColor Red }

# How many migrations the database believes it has applied. Uses the vendored pg
# module rather than psql, which may not be on this PC's PATH. Single-quoted JS
# inside a double-quoted PowerShell string, deliberately: an argument carrying
# double quotes does not survive PowerShell's native-command quoting intact.
function Get-MigrationCount {
  $dbDir = Join-Path $root 'db'
  if (-not (Test-Path -LiteralPath $dbDir)) { return -1 }
  Push-Location -LiteralPath $dbDir
  $probe = "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();const r=await c.query('select count(*)::int n from public.schema_migrations');console.log(r.rows[0].n);await c.end();})().catch(e=>{console.error(e.message);process.exit(1);});"
  $out = & node -e $probe 2>&1
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { return -1 }
  $n = 0
  if ([int]::TryParse((($out | Select-Object -Last 1) -as [string]).Trim(), [ref]$n)) { return $n }
  return -1
}

Write-Host '===================================================' -ForegroundColor Magenta
Write-Host ' LGERP - Roll back an upgrade'                       -ForegroundColor Magenta
Write-Host '===================================================' -ForegroundColor Magenta

if (-not $State) { $State = Join-Path $root 'upgrade-state.json' }
if (-not (Test-Path -LiteralPath $State)) {
  Bad ''
  Bad "  There is no upgrade record at $State."
  Bad '  Rollback.bat can only undo an upgrade that Upgrade.bat performed, because'
  Bad '  that is what records which backup to restore and which folder to go back to.'
  Bad ''
  Bad '  To go back by hand you need two things and both must be from BEFORE the'
  Bad '  upgrade: the old install folder, and a database dump. Then:'
  Bad '    1. stop everything (Uninstall-Service.bat here, or close all LGERP windows)'
  Bad '    2. in the OLD folder:  Restore.bat   and pick that dump'
  Bad '    3. in the OLD folder:  Start.bat  (or Install-Service.bat)'
  Bad '    4. check http://localhost:3000/health shows the OLD build id'
  Bad ''
  exit 1
}

$s = Get-Content -LiteralPath $State -Raw | ConvertFrom-Json

Say ''
Say '  This will undo:'
Say ("    upgraded at : {0}" -f $s.upgradedAt)
Say ("    from build  : {0}" -f $s.oldBuild)
Say ("    to build    : {0}" -f $s.newBuild)
Say ("    old folder  : {0}" -f $s.oldFolder)
Say ("    new folder  : {0}" -f $s.newFolder)
Say ("    backup      : {0}" -f $s.backupFile)
Say ("    status      : {0}" -f $s.status)

if (-not (Test-Path -LiteralPath $s.backupFile)) {
  Bad ''
  Bad "  The backup this rollback needs is not there: $($s.backupFile)"
  Bad '  Without it the database cannot be put back, and rolling back the code alone'
  Bad '  would leave the old build running against a newer schema. Do not do that.'
  Bad ''
  Bad '  Look in the backups folder for the newest dump taken BEFORE the upgrade at'
  Bad "  $($s.upgradedAt), then use:  Restore.bat -File <that file>"
  Bad ''
  exit 1
}
if (-not (Test-Path -LiteralPath $s.oldFolder)) {
  Bad ''
  Bad "  The old install folder is gone: $($s.oldFolder)"
  Bad '  Restoring the database without the old code would leave you with a database'
  Bad '  from before the upgrade and only the new build to run against it.'
  Bad '  Extract the OLD LGERP.zip into that folder again first, then run this.'
  Bad ''
  exit 1
}

Say ''
Warn '  ------------------------------------------------------------'
Warn '   ROLLING BACK REPLACES THE LIVE DATABASE.'
Warn ("   Everything recorded since {0} will be lost:" -f (Get-Item -LiteralPath $s.backupFile).LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
Warn '   requests lodged, bookings made, payments receipted, minutes edited.'
Warn '   There is no version of a rollback that does not have that cost, because'
Warn '   this product has no down-migrations.'
Warn '  ------------------------------------------------------------'
Say ''
$c = Read-Host '  Type ROLLBACK to continue, or press Enter to cancel'
if ($c -ne 'ROLLBACK') { Say ''; Say '  Cancelled. Nothing has been changed.'; Say ''; exit 0 }

# =============================================================================
# 1. Stop the new build
# =============================================================================
Head '[1/4] Stopping the new build'

# Look for BOTH shapes of "LGERP starts at boot on this PC".
#
# Current builds register scheduled tasks; builds up to ai-nlu-2026-08-27e
# registered real Windows services through node-windows, whose vendored
# winsw.exe and sudo.exe got a customer's download deleted by Windows Defender.
# A rollback runs on a machine that may have either, and one it could not see
# would keep starting the build being rolled back, holding the database open
# against the restore.
$svc = @()
foreach ($n in @('LGERP API', 'LGERP Web', 'LGERP Resident App')) {
  try {
    & schtasks.exe /query /tn $n /fo LIST 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $svc += $n }
  } catch { }
}
try { $svc += @(Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'LGERP*' } | ForEach-Object { $_.DisplayName }) } catch { }
if ($svc.Count -gt 0) {
  Say '  Removing what starts the new folder at boot.'
  $unbat = Join-Path $root 'Uninstall-Service.bat'
  if (Test-Path -LiteralPath $unbat) {
    & cmd.exe /c ('"' + $unbat + '" < NUL') | Out-Null
    Start-Sleep -Seconds 3
  } else {
    Warn '  Uninstall-Service.bat is not in this folder - stop LGERP by hand'
    Warn '  (schtasks /end /tn "LGERP API", and the other two).'
    Read-Host '  Press Enter once they are stopped'
  }
} else {
  Warn '  CLOSE every LGERP window now (SERVER, WEBSITE, RESIDENT APP).'
  Warn '  A server still running will hold the database open and the restore will fail.'
  Read-Host '  Press Enter once every LGERP window is closed'
}

# =============================================================================
# 2. Put the database back
# =============================================================================
Head '[2/4] Restoring the database'
Say "  From: $($s.backupFile)"
Say '  Restore.bat asks you to confirm twice - that is the same script, doing its job.'
Say ''

$restore = Join-Path $root 'restore-windows.ps1'
if (-not (Test-Path -LiteralPath $restore)) { $restore = Join-Path $s.oldFolder 'restore-windows.ps1' }
if (-not (Test-Path -LiteralPath $restore)) {
  Bad '  restore-windows.ps1 could not be found in either folder.'
  Bad "  Restore by hand from the old folder:  Restore.bat -File $($s.backupFile)"
  exit 1
}
& $restore -File $s.backupFile
$restoreCode = $LASTEXITCODE
if ($restoreCode -ne 0) {
  Bad ''
  Bad '  The restore did not complete. The database is NOT in a state to run either'
  Bad '  build against. Read the messages above - the usual cause is a server still'
  Bad '  running and holding connections open.'
  Bad '  Close everything, then run Rollback.bat again. The backup file is untouched.'
  Bad ''
  exit 1
}

# A zero exit code is not proof. restore-windows.ps1 exits 0 when the operator
# CANCELS at either of its two confirmations - which is correct behaviour there
# (cancelling is not an error) and would be silently wrong here: this script
# would go on to put the old code in front of a database that is still on the new
# schema, which is the exact state a rollback exists to avoid.
#
# So the restore is checked against a fact recorded before the upgrade ran: the
# number of applied migrations. After a real restore it must be back to that
# number, not the post-upgrade one.
$cfgPath = Join-Path $root 'local-config.ps1'
if (Test-Path -LiteralPath $cfgPath) { . $cfgPath }
$now = Get-MigrationCount
if ($now -lt 0) {
  Warn '  Could not read public.schema_migrations to confirm the restore.'
  Warn '  Check the messages above say the database was restored before continuing.'
  $go = Read-Host '  Continue? (type YES to continue)'
  if ($go -ne 'YES') { Say ''; Say '  Stopped. Nothing further has been changed.'; Say ''; exit 1 }
} elseif ($s.migrationsBefore -ge 0 -and $now -ne $s.migrationsBefore) {
  Bad ''
  Bad "  The database reports $now applied migrations; before the upgrade it had $($s.migrationsBefore)."
  Bad '  The restore did NOT take effect - most likely it was cancelled at one of its'
  Bad '  two confirmations, which exits without an error because cancelling is not one.'
  Bad ''
  Bad '  DO NOT start the old build against this database. Run Rollback.bat again and'
  Bad '  answer both confirmations, or restore by hand:'
  Bad "      Restore.bat -File $($s.backupFile)"
  Bad ''
  exit 1
} else {
  Good "  Database restored - $now applied migrations, matching the pre-upgrade record."
}

# =============================================================================
# 3. Put the old build back in service
# =============================================================================
Head '[3/4] Starting the old build'

if ($s.hadServices) {
  $inbat = Join-Path $s.oldFolder 'Install-Service.bat'
  if (Test-Path -LiteralPath $inbat) {
    # Whichever mechanism the OLD folder's Install-Service.bat uses - a
    # scheduled task on current builds, a real Windows service on one from
    # before ai-nlu-2026-08-27e - is the right one to put back, because it is
    # the old build being restored, not this one.
    Say "  Setting the old build to start at boot again, from $($s.oldFolder)"
    & cmd.exe /c ('"' + $inbat + '" < NUL')
    Start-Sleep -Seconds 5
  } else {
    Warn "  $inbat is missing. Start the old build with its Start.bat instead."
    Read-Host '  Press Enter once it is started'
  }
} else {
  Say '  Start the old build now:'
  Say ("    {0}\Start.bat" -f $s.oldFolder)
  Say ("    {0}\Start-Resident-App.bat" -f $s.oldFolder)
  Read-Host '  Press Enter once it is started'
}

# =============================================================================
# 4. Prove the old build is the one running
# =============================================================================
Head '[4/4] Checking the old build is what is actually running'

$seen = ''
$answered = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $r = Invoke-WebRequest -Uri 'http://localhost:3000/health' -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -eq 200) {
      if ($r.Content -match '"build"\s*:\s*"([^"]+)"') { $seen = $Matches[1] }
      $answered = $true
      break
    }
  } catch { }
  Start-Sleep -Seconds 1
}

Write-Host ''
if (-not $answered) {
  Warn '  The server did not answer at http://localhost:3000/health.'
  Warn "  Start the old build from $($s.oldFolder) and check that address yourself."
} elseif ($seen -eq $s.oldBuild) {
  Good "  Build running: $seen   - the old build is back."
} else {
  Bad "  Build running: $seen"
  Bad "  Build expected: $($s.oldBuild)"
  Bad '  Something other than the old folder is serving. Close every LGERP window, make'
  Bad "  sure nothing starts from $($s.newFolder), and start the old build again."
}

# The record is kept, not deleted: it is the evidence of what happened and when,
# and somebody will want it when they try the upgrade again.
try {
  $s.status = 'rolled-back'
  $s | ConvertTo-Json | Set-Content -LiteralPath $State -Encoding UTF8
} catch { }

Write-Host ''
Say '  ------------------------------------------------------------'
Say '   Rolled back. Now, in the app: sign in and check the registers you'
Say '   use every day look as they did before the upgrade.'
Say ''
Say '   Anything recorded between the backup and now is gone. If people were'
Say '   working in the new build, tell them what window of work was lost.'
Say ''
Say ("   The upgrade record is kept at {0} - send it with any support request." -f $State)
Say '  ------------------------------------------------------------'
Write-Host ''
