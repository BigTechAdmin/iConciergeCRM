# LGERP - prove the newest backup can be restored, and record the result.
# Restores the newest production backup into a scratch database, checks it
# against the live one, drops the scratch copy, and records the outcome in
# System Health. The live database is only read, apart from that one record.
# See db/restore-test.js and docs/LGERP-disaster-recovery.md.
param(
  [string]$File = '',
  [string]$Dir = '',
  [switch]$Keep
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

Write-Host "===================================================" -ForegroundColor Magenta
Write-Host " LGERP - Restore test"                               -ForegroundColor Magenta
Write-Host "===================================================" -ForegroundColor Magenta

if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Host "`n  local-config.ps1 not found. Please run Setup.bat first.`n" -ForegroundColor Red
  exit 1
}
. "$root\local-config.ps1"
if (-not $env:DATABASE_URL) { Write-Host "`n  DATABASE_URL is not set.`n" -ForegroundColor Red; exit 1 }

# pg_restore is found the same way restore-windows.ps1 finds it.
$cmd = Get-Command 'pg_restore' -ErrorAction SilentlyContinue
if (-not $cmd) {
  $bin = Get-ChildItem -LiteralPath 'C:\Program Files\PostgreSQL' -Directory -ErrorAction SilentlyContinue |
         Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'bin' } |
         Where-Object { Test-Path -LiteralPath (Join-Path $_ 'pg_restore.exe') } | Select-Object -First 1
  if ($bin) { $env:PATH = "$bin;$env:PATH" }
}

$nodeArgs = @("$root\db\restore-test.js")
if ($File) { $nodeArgs += @('--file', $File) }
if ($Dir)  { $nodeArgs += @('--dir', $Dir) }
if ($Keep) { $nodeArgs += '--keep' }
& node @nodeArgs
exit $LASTEXITCODE
