# =============================================================================
# Property System - check the database is being written to.
# Double-click Check-Database.bat to run this. It only READS the database.
# =============================================================================
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

Write-Host "Checking your database..." -ForegroundColor Magenta

if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Host "`nIt looks like setup hasn't run yet." -ForegroundColor Red
  Write-Host "Please double-click Setup.bat first, then try this again."
  Read-Host "`nPress Enter to close"; exit 1
}

# Load the SAME connection the app uses (sets $env:DATABASE_URL)
. "$root\local-config.ps1"

# The database tools must ALREADY be here. This used to run `npm install` when
# they were not, and it was the last place in the product that did.
#
# Two things were wrong with it, and they are the same two setup-windows.ps1
# spells out at length where it explains why the pattern was removed there:
#
#   * it needs the internet. On an air-gapped council PC Check-Database.bat sat
#     there until npm timed out, printed a wall of npm errors, and then failed
#     with MODULE_NOT_FOUND anyway. "Nothing is downloaded" was not true.
#
#   * it was `npm install`, not `npm ci`, so it resolved fresh versions and
#     ignored the lock file shipped beside it. Different software, same zip - on
#     the one script whose whole job is to tell a council the truth about their
#     database.
#
# The package ships db\node_modules already installed. If it is not there the
# copy is incomplete, and the only honest thing to do is say so and stop.
if (-not (Test-Path -LiteralPath "$root\db\node_modules\pg")) {
  Write-Host "`nThis copy of LGERP is incomplete:" -ForegroundColor Red
  Write-Host "  db\node_modules\pg is missing, so the database tools cannot run." -ForegroundColor Red
  Write-Host ""
  Write-Host "  That normally means the download or the unzip did not finish. Delete this"  -ForegroundColor Yellow
  Write-Host "  folder, unzip LGERP.zip again (right-click the ZIP file itself and choose"  -ForegroundColor Yellow
  Write-Host "  'Extract All' - do not open the ZIP and drag files out of it), then run"    -ForegroundColor Yellow
  Write-Host "  Setup again."                                                               -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  If your antivirus quarantined something, that will do it too."              -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  Nothing is downloaded to repair this - a fresh unzip is the repair."        -ForegroundColor Yellow
  Read-Host "`nPress Enter to close"; exit 1
}

Push-Location -LiteralPath "$root\db"
node check.js
$code = $LASTEXITCODE
Pop-Location

if ($code -ne 0) {
  Write-Host "`nThe check reported a problem (see above)." -ForegroundColor Yellow
}
Read-Host "`nPress Enter to close"
