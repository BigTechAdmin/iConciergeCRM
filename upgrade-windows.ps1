# =============================================================================
# LGERP - upgrade an existing install to this build, with a rollback that works.
#
# Double-click Upgrade.bat to run this. Run it from the NEW folder (the one you
# just extracted), and point it at the OLD one.
#
#   Upgrade.bat                          ask for the old folder
#   Upgrade.bat -From C:\LGERP           say it up front
#   Upgrade.bat -From C:\LGERP -Demo     the old install was an evaluation
#   Upgrade.bat -VerifyOnly              just re-run the checks at the end
#
# -----------------------------------------------------------------------------
# WHAT THIS REPLACES, AND WHY IT HAD TO
#
# The documented upgrade was: uninstall the services, extract the new zip, run
# Setup, install the services again - with no rollback other than "keep the old
# folder". Keeping the old folder rolls back the CODE. It does not roll back the
# DATABASE, and the new build's migrations have already run against it by then.
#
# There is no down-migration mechanism in this product and there is not going to
# be one: db\run.js applies db\migrations\*.sql in filename order, records each
# in public.schema_migrations, and has no command that removes one. Migrations
# are FORWARD-ONLY, by design and in fact.
#
# So a real rollback is: RESTORE THE DATABASE AND GO BACK TO THE OLD FOLDER,
# TOGETHER. Neither half is a rollback on its own. That is only possible if a
# backup was taken before the migrations ran - which is why this script takes one
# itself, and stops if it cannot.
#
# THE KEYRING IS SAFE FROM THIS, ON PURPOSE. The key that decrypts the mail
# password, the single sign-on secret, the AI key, every staff authenticator seed
# and - if you have turned it on - every attachment, lives at
# %PROGRAMDATA%\LGERP\secret-keyring.json. That is OUTSIDE the install folder
# precisely so that extracting a new build over the top cannot destroy it. This
# script never writes to, moves or deletes that file. It checks it is where it
# should be and refuses to run if somebody has moved it INSIDE the install folder,
# because that is the one arrangement an upgrade would silently destroy.
# =============================================================================
param(
  [string]$From = '',
  [switch]$Clean,
  [switch]$Demo,
  [switch]$VerifyOnly,
  [int]$Keep = 14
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

function Stop-Here($why) {
  Write-Host ''
  Bad '  ------------------------------------------------------------'
  Bad "   STOPPED: $why"
  Bad '  ------------------------------------------------------------'
  Write-Host ''
  exit 1
}

# Read a  $env:NAME = 'VALUE'  settings file into a hashtable, without running it.
function Read-Settings($file) {
  $h = @{}
  if (-not (Test-Path -LiteralPath $file)) { return $h }
  foreach ($line in (Get-Content -LiteralPath $file)) {
    if ($line -match "^\s*\`$env:(\w+)\s*=\s*'([^']*)'") { $h[$Matches[1]] = $Matches[2] }
  }
  return $h
}

function Get-BuildStamp($folder) {
  $f = Join-Path $folder 'apps\api\src\version.ts'
  if (-not (Test-Path -LiteralPath $f)) { return '(unknown)' }
  $txt = Get-Content -LiteralPath $f -Raw
  if ($txt -match "APP_BUILD\s*=\s*'([^']+)'") { return $Matches[1] }
  return '(unknown)'
}

# How many migrations the database believes it has applied. Uses the vendored pg
# module rather than psql, because pg ships inside the package and psql may not
# be on this PC's PATH.
function Get-MigrationCount {
  $dbDir = Join-Path $root 'db'
  Push-Location -LiteralPath $dbDir
  # Single-quoted JS inside a double-quoted PowerShell string, deliberately: an
  # argument carrying double quotes does not survive PowerShell's native-command
  # quoting intact. There is no  $  anywhere in it, so nothing interpolates.
  $probe = "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();const r=await c.query('select count(*)::int n from public.schema_migrations');console.log(r.rows[0].n);await c.end();})().catch(e=>{console.error(e.message);process.exit(1);});"
  $out = & node -e $probe 2>&1
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { return -1 }
  $n = 0
  if ([int]::TryParse((($out | Select-Object -Last 1) -as [string]).Trim(), [ref]$n)) { return $n }
  return -1
}

# Find whatever is starting LGERP at boot on this PC, in BOTH shapes.
#
# Up to build ai-nlu-2026-08-27e, Install-Service.bat registered three real
# Windows services through node-windows. That package vendors winsw.exe and
# sudo.exe, Windows Defender deleted a customer's download of LGERP.zip over
# them (Trojan:Win32/MalUri.A!cl, Severe), and the install was rebuilt on
# schtasks.exe - so on current builds these are SCHEDULED TASKS and Get-Service
# finds nothing at all.
#
# Both are looked for, because the machine being upgraded is by definition
# running the OLD build: a council coming from an older zip has real services,
# and an upgrade that could not see them would leave them registered, pointing
# at the folder it is about to replace, fighting the new tasks for ports 3000,
# 5173 and 8081. Each result carries a Kind so the messages further down can say
# which it is rather than calling a scheduled task a service.
function Get-LgerpBackgroundTasks {
  $found = @()

  # Scheduled tasks. schtasks.exe rather than Get-ScheduledTask, because the
  # latter needs the ScheduledTasks module and this must work on an SOE where
  # PowerShell is old or trimmed. /fo LIST is stable across Windows versions.
  foreach ($n in @('LGERP API', 'LGERP Web', 'LGERP Resident App')) {
    try {
      $out = & schtasks.exe /query /tn $n /fo LIST 2>$null
      if ($LASTEXITCODE -eq 0) {
        $status = 'Unknown'
        foreach ($line in $out) {
          if ($line -match '^\s*Status:\s*(.+?)\s*$') { $status = $Matches[1] }
        }
        # A boot task that is not currently executing shows as "Ready", which is
        # the normal state for one whose server has stopped - so "Running" is
        # the only value that means the server is up.
        $found += [pscustomobject]@{ DisplayName = $n; Status = $status; Kind = 'scheduled task' }
      }
    } catch { }
  }

  # Real services from an older build.
  try {
    foreach ($s in @(Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'LGERP*' })) {
      $found += [pscustomobject]@{ DisplayName = $s.DisplayName; Status = "$($s.Status)"; Kind = 'Windows service (from an older build)' }
    }
  } catch { }

  return @($found)
}

# Kept under the old name so nothing else in this file had to change meaning.
function Get-LgerpServices { return Get-LgerpBackgroundTasks }

$statePath = Join-Path $root 'upgrade-state.json'

Write-Host '===================================================' -ForegroundColor Magenta
Write-Host ' LGERP - Upgrade'                                    -ForegroundColor Magenta
Write-Host '===================================================' -ForegroundColor Magenta

# =============================================================================
# VERIFICATION - also runnable on its own with -VerifyOnly.
#
# An upgrade that ends without proving the new build is the one running is not
# finished. Nearly every "the update did not work" report this product has had
# was a stale server that was never actually restarted.
# =============================================================================
function Invoke-Verification($expectedBuild, $migrationsBefore) {
  Head '[verify] Proving the new build is the one actually running'

  $apiPort = 3000
  if ($env:PORT) { $n = 0; if ([int]::TryParse($env:PORT, [ref]$n)) { $apiPort = $n } }
  $healthUrl = "http://localhost:$apiPort/health"

  $seen = ''
  $ok = $false
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $r = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) {
        $body = $r.Content
        if ($body -match '"build"\s*:\s*"([^"]+)"') { $seen = $Matches[1] }
        $ok = $true
        break
      }
    } catch { }
    Start-Sleep -Seconds 1
    if ($i -eq 14) { Say '  still waiting for the server to answer...' }
  }

  if (-not $ok) {
    Warn "  The server did not answer at $healthUrl."
    Warn '  Start it (Start.bat, or the "LGERP API" scheduled task) and run:  Upgrade.bat -VerifyOnly'
    return $false
  }

  if ($seen -eq $expectedBuild) {
    Good "  Build running: $seen   - this is the new build."
  } else {
    Bad   "  Build running: $seen"
    Bad   "  Build expected: $expectedBuild"
    Bad   '  The OLD server is still running. Fully close every LGERP window (or stop'
    Bad   '  the LGERP background tasks - Uninstall-Service.bat, or schtasks /end /tn "LGERP API"),'
    Bad   '  then start again from THIS folder and re-verify with:'
    Bad   '      Upgrade.bat -VerifyOnly'
    return $false
  }

  $after = Get-MigrationCount
  if ($after -lt 0) {
    Warn '  Could not read public.schema_migrations to confirm the database version.'
    Warn '  Run Check-Database.bat and look for errors.'
    return $false
  }
  $expected = @(Get-ChildItem -LiteralPath (Join-Path $root 'db\migrations') -Filter '*.sql' -ErrorAction SilentlyContinue).Count
  Say "  Migrations applied: $after   (this build ships $expected migration files)"
  if ($migrationsBefore -ge 0) { Say "  Before the upgrade:  $migrationsBefore" }
  if ($after -lt $expected) {
    Bad '  The database is BEHIND this build. Some migrations did not apply.'
    Bad '  Run Check-Database.bat, read the error, and see UPDATE-AND-VERIFY.txt.'
    return $false
  }
  Good '  The database is at this build.'

  $svc = Get-LgerpServices
  if ($svc.Count -gt 0) {
    Say ''
    Say '  Starting automatically at boot:'
    foreach ($s in $svc) { Say ("    {0,-22} {1,-12} ({2})" -f $s.DisplayName, $s.Status, $s.Kind) }
    $stopped = @($svc | Where-Object { $_.Status -ne 'Running' })
    if ($stopped.Count -gt 0) {
      # A scheduled task sitting at "Ready" means its trigger has not fired -
      # i.e. the server is NOT up. Say where to look for each shape, because
      # sending somebody to services.msc for a scheduled task wastes the part of
      # an upgrade window where they still have time to fix it.
      Warn '  One or more of these is not running:'
      foreach ($s in $stopped) { Warn ("    {0,-22} {1,-12} ({2})" -f $s.DisplayName, $s.Status, $s.Kind) }
      Warn '  Scheduled tasks: start with  schtasks /run /tn "LGERP API"  (or Task Scheduler).'
      Warn '  Windows services from an older build: start them in the Services app.'
      return $false
    }
    $resident = @($svc | Where-Object { $_.DisplayName -eq 'LGERP Resident App' })
    if ($resident.Count -eq 0) {
      Warn '  There is no "LGERP Resident App" task. The resident app is not auto-starting;'
      Warn '  re-run Install-Service.bat as administrator from this folder to add it.'
    }
  }

  Write-Host ''
  Good '  ------------------------------------------------------------'
  Good '   VERIFIED: the new build is running and the database matches.'
  Good '  ------------------------------------------------------------'
  return $true
}

if ($VerifyOnly) {
  $cfgPath = Join-Path $root 'local-config.ps1'
  if (Test-Path -LiteralPath $cfgPath) { . $cfgPath }
  $before = -1
  if (Test-Path -LiteralPath $statePath) {
    try { $before = (Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json).migrationsBefore } catch { $before = -1 }
  }
  $r = Invoke-Verification (Get-BuildStamp $root) $before
  if ($r) { exit 0 } else { exit 1 }
}

if ($Demo -and $Clean) { Stop-Here 'Choose one of -Demo or -Clean, not both.' }

# =============================================================================
# 1. Is THIS folder a complete new build?
# =============================================================================
Head '[1/8] Checking this package is complete'

# =============================================================================
# WHICH NODE.JS, AND WHICH POSTGRESQL
# =============================================================================
# This block is IDENTICAL in setup-windows.ps1 and upgrade-windows.ps1, and
# db/pslogic.ps1 asserts that it stays identical. Two copies of a version
# comparison that disagree is a council refused by one script and waved through
# by the other.
#
# Until now Setup and Upgrade checked only that `node --version` did not throw,
# and neither looked at PostgreSQL at all. So a council on an out-of-date Node
# got all the way through Setup and found out at the end that the server would
# not start, and a council on PostgreSQL 14 got a schema load that stopped part
# way through with a syntax error nobody on the phone could explain. Both are
# knowable in a second, before anything is written.
#
# THE FLOORS, AND WHERE THEY COME FROM
#   Node.js 20. The API calls the global `fetch` (apps\api\src\servicerequests
#   and the public-holiday sync), which does not exist before Node 18, and Node
#   18 left support in April 2025. 20 is what every release is built and tested
#   on and what INSTALL-TEST-PLAN.md asks a council to install, so 20 is the
#   number to refuse below. Refusing at 18 instead would let a council put their
#   rates register on a runtime that stopped getting security fixes.
#
#   PostgreSQL 15. Migrations 0046 and 0242 declare unique indexes with
#   NULLS NOT DISTINCT, which arrived in PostgreSQL 15. On 14 the schema load
#   stops in the middle of 0046 and leaves a half-built database. Nothing in the
#   product needs 16, so 15 is accepted rather than refused, with a sentence
#   saying that 16 is the version every release is tested against.
#
# WHY THE NUMBERS ARE COMPARED RATHER THAN THE STRINGS
# 'v9.6.24' sorts AFTER 'v10.0.0', and '16.9' sorts after '16.10'. Both answers
# are backwards, and both are versions a council could be sitting on.
# =============================================================================
$NodeFloor = '20'
$PgFloor   = '15'
$PgTested  = '16'

# Pull the version numbers out of whatever a tool printed, as a list of numbers.
# An EMPTY list means "there is no version in this text", which is deliberately
# not the same answer as "too old" - see Test-VersionAtLeast.
function Get-VersionParts([string] $Text) {
  # The first non-empty line and no more. A Node version manager, a corporate
  # shim or an antivirus hook can add lines of its own, and the version is
  # always on the first one.
  $first = @(([string]$Text) -split '\r?\n' | Where-Object { $_.Trim() }) | Select-Object -First 1
  if (-not $first) { return @() }

  # PostgreSQL prints its own name in front of the number in every form of the
  # answer it gives: "psql (PostgreSQL) 16.4", "pg_dump (PostgreSQL) 16.4
  # (Debian 16.4-1.pgdg120+1)", and "PostgreSQL 16.4 on x86_64-pc-linux-gnu,
  # compiled by gcc". The Debian and Ubuntu build strings repeat the number
  # inside brackets afterwards, so it is the FIRST number after the name that
  # means anything.
  $m = [regex]::Match($first, 'PostgreSQL\)?\s+(\d{1,9}(?:\.\d{1,9})*)')
  if (-not $m.Success) {
    # `node --version` answers v20.11.1, and `SHOW server_version` answers a
    # bare 16.4 with nothing in front of it. A release candidate answers 17rc1
    # and a development build 18devel, so the number stops where the letters
    # start rather than the whole word having to be a number.
    $m = [regex]::Match($first, '(?<![\d.])v?(\d{1,9}(?:\.\d{1,9})*)')
  }
  if (-not $m.Success) { return @() }
  return @($m.Groups[1].Value -split '\.' | ForEach-Object { [int64]$_ })
}

# Compare two lists of version numbers, component by component and NUMERICALLY.
# A missing component counts as zero, so 16 and 16.0 are the same version.
# Returns -1, 0 or 1, the way Compare-Object and [string]::Compare do.
function Compare-VersionParts($Left, $Right) {
  # The @() is load-bearing. PowerShell unrolls a one-element array, so a
  # version like '17' arrives here as a bare number and .Count would then be the
  # count of a scalar rather than of a list.
  $a = @($Left); $b = @($Right)
  $n = [Math]::Max($a.Count, $b.Count)
  for ($i = 0; $i -lt $n; $i++) {
    $x = if ($i -lt $a.Count) { [int64]$a[$i] } else { [int64]0 }
    $y = if ($i -lt $b.Count) { [int64]$b[$i] } else { [int64]0 }
    if ($x -lt $y) { return -1 }
    if ($x -gt $y) { return 1 }
  }
  return 0
}

# Is what the tool reported at least the floor this build needs?
#
# $true and $false mean what they say. $null means the text carried no version
# at all, and that is NOT "too old": a tool this script cannot read is reported
# to the operator and the install carries on. Refusing over an unreadable string
# would strand a council whose PostgreSQL is perfectly new enough, which is the
# more expensive mistake of the two.
function Test-VersionAtLeast([string] $Reported, [string] $Floor) {
  $parts = @(Get-VersionParts $Reported)
  if ($parts.Count -eq 0) { return $null }
  return ((Compare-VersionParts $parts (Get-VersionParts $Floor)) -ge 0)
}

# Ask the SERVER which PostgreSQL it is, rather than asking psql.exe.
#
# psql, pg_dump and the server can be three different versions on one PC: a
# council that installed 16 beside an old 12 has both sets of client tools on the
# PATH, and the one that answers first is whichever the installer put in front.
# It is the SERVER that has to understand the schema, so the server is what gets
# asked. DATABASE_URL must already be set and already proven to connect.
#
# An empty answer means the question could not be asked at all. The caller
# reports that and carries on rather than refusing, for the reason given on
# Test-VersionAtLeast.
function Get-PostgresServerVersion([string] $DbFolder) {
  # Single-quoted JS inside a double-quoted PowerShell string, deliberately, and
  # for the reason Get-MigrationCount in upgrade-windows.ps1 states: an argument
  # carrying double quotes does not survive Windows PowerShell's native-command
  # quoting intact, and Setup.bat runs this under `powershell`, not `pwsh`. There
  # is no  $  anywhere in it, so nothing interpolates on the way through either.
  $probe = "const {Client}=require('pg');(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();const r=await c.query('show server_version');console.log(r.rows[0].server_version);await c.end();})().catch(()=>{process.exit(1);});"
  $out = ''
  Push-Location -LiteralPath $DbFolder
  try {
    $out = & node -e $probe 2>&1
    if ($LASTEXITCODE -ne 0) { $out = '' }
  } catch { $out = '' } finally { Pop-Location }
  # The LAST line, because a shim or a deprecation notice writes its own line
  # first and the answer is always the one node itself printed.
  return ((($out | Select-Object -Last 1) -as [string])).Trim()
}

$nodev = $null
try { $nodev = (node --version) } catch { }
if (-not $nodev) { Stop-Here 'Node.js is not installed on this PC. Install the LTS version from https://nodejs.org and run this again.' }
$nodeOk = Test-VersionAtLeast $nodev $NodeFloor
if ($nodeOk -eq $false) {
  Stop-Here ("Node.js $(([string]$nodev).Trim()) is too old for this build. LGERP needs Node.js $NodeFloor or later. " +
             "Install the current LTS version from https://nodejs.org, then CLOSE this window, open a new " +
             "one and run Upgrade.bat again - a window opened before the install still has the old version " +
             "on its PATH. Nothing has been changed.")
}
if ($null -eq $nodeOk) {
  Warn "  Node.js answered '$(([string]$nodev).Trim())', which this script could not read as a version."
  Warn "  The upgrade will carry on. LGERP needs Node.js $NodeFloor or later."
}
Say "  Node.js $nodev"

foreach ($f in @('apps\api\dist\main.js', 'apps\web\dist\index.html', 'apps\mobile\dist\index.html', 'db\run.js', 'backup-windows.ps1', 'restore-windows.ps1')) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $f))) {
    Stop-Here "This folder is not a complete LGERP build - $f is missing. Extract LGERP.zip again, into a fresh empty folder, and run Upgrade.bat from there."
  }
}

# The same completeness test Setup does: file count and byte total per vendored
# tree. It catches a truncated download or an extract that hit Windows' 260-char
# path limit - both of which otherwise fail much later and much less clearly.
$manifestPath = Join-Path $root 'vendor-manifest.json'
if (Test-Path -LiteralPath $manifestPath) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  foreach ($tree in $manifest.trees) {
    $dir = Join-Path $root ($tree.path -replace '/', '\')
    if (-not (Test-Path -LiteralPath $dir)) { Stop-Here "The shipped dependencies are missing ($($tree.path)). Extract LGERP.zip again into a fresh empty folder." }
    $files = @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue)
    $bytes = 0; foreach ($x in $files) { $bytes += $x.Length }
    if ($files.Count -ne $tree.files -or $bytes -ne $tree.bytes) {
      Stop-Here "This copy of LGERP is incomplete ($($tree.path) has $($files.Count) files / $bytes bytes, expected $($tree.files) / $($tree.bytes)). Extract LGERP.zip again into a fresh empty folder."
    }
  }
  Good '  The package is complete.'
} else {
  Warn '  vendor-manifest.json is missing, so completeness could not be checked.'
}

$newBuild = Get-BuildStamp $root
Say "  New build: $newBuild"

# =============================================================================
# 2. Where is the old install?
# =============================================================================
Head '[2/8] Finding the install you are upgrading'

if (-not $From) {
  Say '  Which folder is the CURRENT (old) LGERP install?'
  Say '  It is the one with local-config.ps1 in it - usually C:\LGERP or similar.'
  $From = Read-Host '  Old folder'
}
$From = $From.Trim().Trim('"')
if (-not $From) { Stop-Here 'No folder was given.' }
if (-not (Test-Path -LiteralPath $From)) { Stop-Here "There is no folder at $From" }

$old = (Resolve-Path -LiteralPath $From).Path
$newPath = (Resolve-Path -LiteralPath $root).Path
if ($old -eq $newPath) {
  Stop-Here 'The old folder and this folder are the same. Extract the new LGERP.zip into a FRESH, EMPTY folder and run Upgrade.bat from there - extracting over the top leaves stale files behind and destroys the folder you would roll back to.'
}
if (-not (Test-Path -LiteralPath (Join-Path $old 'local-config.ps1'))) {
  Stop-Here "$old does not look like an LGERP install (no local-config.ps1). If this is a first install rather than an upgrade, run Setup.bat instead."
}

$oldBuild = Get-BuildStamp $old
Say "  Old folder: $old"
Say "  Old build:  $oldBuild"
Say "  New folder: $newPath"
Say "  New build:  $newBuild"
if ($oldBuild -eq $newBuild) {
  Warn '  These are the same build. There is nothing to upgrade to.'
  $go = Read-Host '  Continue anyway? (type YES to continue)'
  if ($go -ne 'YES') { Say '  Cancelled. Nothing has been changed.'; exit 0 }
}

# =============================================================================
# 3. The keyring - confirm the upgrade cannot destroy or orphan it
# =============================================================================
Head '[3/8] Checking the encryption keyring is safe from this upgrade'

$oldCfg  = Read-Settings (Join-Path $old 'local-config.ps1')
$oldNet  = Read-Settings (Join-Path $old 'local-network.ps1')
$keyFile = ''
if ($oldNet.ContainsKey('LGERP_SECRET_KEY_FILE')) { $keyFile = $oldNet['LGERP_SECRET_KEY_FILE'] }
if ($oldCfg.ContainsKey('LGERP_SECRET_KEY_FILE')) { $keyFile = $oldCfg['LGERP_SECRET_KEY_FILE'] }
if (-not $keyFile -and $env:LGERP_SECRET_KEY_FILE) { $keyFile = $env:LGERP_SECRET_KEY_FILE }

$rawKeySet = ($oldCfg.ContainsKey('LGERP_SECRET_KEY') -or $oldNet.ContainsKey('LGERP_SECRET_KEY') -or [bool]$env:LGERP_SECRET_KEY)

if (-not $keyFile) {
  $base = $env:PROGRAMDATA
  if (-not $base) { $base = $env:ALLUSERSPROFILE }
  if (-not $base) { $base = $env:LOCALAPPDATA }
  if ($base) { $keyFile = Join-Path $base 'LGERP\secret-keyring.json' }
}
$keyFile = [Environment]::ExpandEnvironmentVariables($keyFile)

if ($rawKeySet) {
  Warn '  The key is supplied as LGERP_SECRET_KEY (a value, not a file).'
  Warn '  Make sure that value is carried into the new settings before you start the'
  Warn '  system, or the encrypted settings will read as unavailable.'
}

if ($keyFile) {
  Say "  Keyring: $keyFile"
  $kf = $keyFile
  # The one arrangement an upgrade destroys: a keyring INSIDE an install folder.
  # Extract-over-the-top or "delete the old folder when it all works" takes it
  # with them, and the symptom is single sign-on and email quietly failing weeks
  # later - by which time the file is in nobody's recycle bin.
  if ($kf.ToLower().StartsWith($old.ToLower()) -or $kf.ToLower().StartsWith($newPath.ToLower())) {
    Bad '  The keyring is INSIDE an LGERP install folder.'
    Bad '  That is the one place it must never be: an upgrade replaces that folder, and'
    Bad '  losing this file makes the mail password, the single sign-on secret, the AI'
    Bad '  key, every staff authenticator seed and every encrypted attachment'
    Bad '  permanently unreadable.'
    Bad ''
    Bad '  Move it out first (both steps, in this order):'
    Bad "    1. copy  $kf"
    Bad '       to     %PROGRAMDATA%\LGERP\secret-keyring.json'
    Bad '    2. remove any LGERP_SECRET_KEY_FILE line pointing at the old location'
    Bad '  then run Upgrade.bat again. See RUNBOOK section 7.1.'
    Stop-Here 'the keyring would be destroyed by this upgrade'
  }
  if (Test-Path -LiteralPath $kf) {
    Good '  Found, and outside every install folder. This upgrade does not touch it.'
    $stamp = (Get-Item -LiteralPath $kf).LastWriteTime.ToString('yyyy-MM-dd HH:mm')
    Say   "  Last changed: $stamp"
    Warn  '  Do you have a COPY of it, somewhere other than the backups folder? If not,'
    Warn  '  take one now - it is the only thing a database restore cannot replace.'
  } else {
    Say '  Not present yet. That is normal if nothing encrypted has been stored; the API'
    Say '  creates it the first time it needs one. Nothing to preserve.'
  }
}

# =============================================================================
# 4. Carry the council's own settings across
# =============================================================================
Head '[4/8] Carrying your settings across to the new folder'

# local-config.ps1 is copied, not regenerated, so nobody has to re-type the
# database password and a mistyped one cannot break a working install.
$carried = @()
foreach ($f in @('local-config.ps1', 'local-network.ps1', 'local-brand.ps1')) {
  $src = Join-Path $old $f
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $root $f) -Force; $carried += $f }
}
foreach ($f in @('apps\web\brand.json', 'apps\mobile\brand.json')) {
  $src = Join-Path $old $f
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $root $f) -Force; $carried += $f }
}

# Anything a council put in apps\mobile\pwa themselves - a logo, most likely.
# Only files the new build does not already ship are copied, so nothing shipped
# is ever overwritten by an older copy of itself.
$oldPwa = Join-Path $old 'apps\mobile\pwa'
$newPwa = Join-Path $root 'apps\mobile\pwa'
if ((Test-Path -LiteralPath $oldPwa) -and (Test-Path -LiteralPath $newPwa)) {
  foreach ($f in (Get-ChildItem -LiteralPath $oldPwa -File -ErrorAction SilentlyContinue)) {
    $dest = Join-Path $newPwa $f.Name
    if (-not (Test-Path -LiteralPath $dest)) { Copy-Item -LiteralPath $f.FullName -Destination $dest -Force; $carried += "apps\mobile\pwa\$($f.Name)" }
  }
}

if ($carried.Count -gt 0) { foreach ($c in $carried) { Say "  copied: $c" } }
else { Warn '  Nothing was carried across - check the old folder is the right one.' }

$cfgPath = Join-Path $root 'local-config.ps1'
if (-not (Test-Path -LiteralPath $cfgPath)) { Stop-Here 'local-config.ps1 was not copied, so this upgrade has no database to work on.' }
. $cfgPath
if (-not $env:DATABASE_URL) { Stop-Here 'DATABASE_URL is not set by the copied local-config.ps1.' }

# Is the PostgreSQL behind that URL new enough for the migrations in this build?
#
# Asked HERE: after the configuration is loaded, and before the system is
# stopped, before the backup and long before a migration runs. A refusal at this
# point has changed nothing at all, whereas the same refusal discovered by
# migration 0046 would be a half-applied schema on a council's live register.
#
# It is not hypothetical for an upgrade the way it is for a fresh install: a
# council can quite reasonably be running an older LGERP happily on PostgreSQL
# 14 and only meet the floor when a newer build's migrations arrive.
$pgVersion = Get-PostgresServerVersion (Join-Path $root 'db')
$pgOk = Test-VersionAtLeast $pgVersion $PgFloor
if ($pgOk -eq $false) {
  Stop-Here ("PostgreSQL $pgVersion is too old for this build. LGERP needs PostgreSQL $PgFloor or later, and " +
             "every release is tested on $PgTested. Two of its unique indexes are declared NULLS NOT DISTINCT, " +
             "which PostgreSQL $PgFloor introduced, so on this server the migrations would stop part way through " +
             "and leave the database between two builds. Upgrade PostgreSQL to $PgTested first, then run " +
             "Upgrade.bat again. Nothing has been changed and the old install is still the one running.")
}
if ($null -eq $pgOk) {
  Warn '  PostgreSQL did not answer with a version this script could read.'
  Warn "  The upgrade will carry on. LGERP needs PostgreSQL $PgFloor or later."
} elseif ((Compare-VersionParts (Get-VersionParts $pgVersion) (Get-VersionParts $PgTested)) -lt 0) {
  Warn "  PostgreSQL $pgVersion will run this build, but every LGERP release is tested against"
  Warn "  PostgreSQL $PgTested. Plan the PostgreSQL upgrade separately from this one."
} else {
  Say "  PostgreSQL $pgVersion"
}

# =============================================================================
# 5. Stop the old install (nothing may be running against that database)
# =============================================================================
Head '[5/8] Stopping the system'

$svc = Get-LgerpServices
$hadServices = ($svc.Count -gt 0)
if ($hadServices) {
  Say '  LGERP is set to start at boot on this PC:'
  foreach ($s in $svc) { Say ("    {0,-22} {1,-12} ({2})" -f $s.DisplayName, $s.Status, $s.Kind) }
  Say ''
  Say '  These must be removed from the OLD folder - a scheduled task (like a'
  Say '  service before it) records the full path of the script it runs, so one'
  Say '  left behind points at a folder you are about to stop using and will try'
  Say '  to start the old build at every boot.'
  # The old folder's uninstaller is called as NODE, not as the .bat.
  #
  # Uninstall-Service.bat checks it is elevated, checks node is present, and then
  # runs exactly this script. This window has already established both. Calling
  # the .bat meant feeding it `cmd /c '"<path>" < NUL'` so its `pause` could not
  # block the upgrade, and PowerShell escapes the quotes inside that argument as
  # \" , which cmd.exe does not understand - so the call could fail while looking
  # like it worked. The cost of that is not cosmetic: the old folder's boot tasks
  # stay registered, and at the next reboot the PREVIOUS build starts against the
  # newly-migrated database.
  $unjs = Join-Path $old 'service\uninstall-service.js'
  if (Test-Path -LiteralPath $unjs) {
    Say "  Running: node $unjs"
    & node $unjs
    Start-Sleep -Seconds 3
    $still = Get-LgerpServices
    if ($still.Count -gt 0) {
      Warn '  Some are still registered. If this window is not running as'
      Warn '  administrator, close it and re-run Upgrade.bat as administrator.'
      foreach ($s in $still) { Warn ("    {0,-22} {1,-12} ({2})" -f $s.DisplayName, $s.Status, $s.Kind) }
      $go = Read-Host '  Continue anyway? (type YES to continue)'
      if ($go -ne 'YES') { Say '  Cancelled. Nothing has been changed.'; exit 0 }
    } else {
      Good '  Removed.'
    }
  } else {
    Warn "  $unjs does not exist. Remove them by hand before continuing"
    Warn '  (schtasks /delete /tn "LGERP API" /f, and the other two).'
    Read-Host '  Press Enter once they are stopped'
  }
} else {
  Say '  Nothing starts LGERP at boot on this PC, so it is started from the .bat files.'
  Warn '  CLOSE these windows now if any are open:'
  Warn '    "PROPERTY SYSTEM - SERVER"    "PROPERTY SYSTEM - WEBSITE"    "LGERP - RESIDENT APP"'
  Warn '  A server left running holds the database open and will keep serving the OLD'
  Warn '  build after this finishes - which is what nearly every "the update did not'
  Warn '  work" report has turned out to be.'
  Read-Host '  Press Enter once every LGERP window is closed'
}

# =============================================================================
# 6. BACK UP - before a single migration runs
# =============================================================================
Head '[6/8] Backing up the database (this is the rollback point)'

$backupDir = Join-Path $old 'backups'
if (-not (Test-Path -LiteralPath $backupDir)) { $backupDir = Join-Path $root 'backups' }
Say "  Into: $backupDir"

$startedAt = Get-Date
$backupScript = Join-Path $root 'backup-windows.ps1'
& $backupScript -To $backupDir -Keep $Keep
$backupCode = $LASTEXITCODE

$fresh = @(Get-ChildItem -LiteralPath $backupDir -Filter 'lgerp_*.dump' -ErrorAction SilentlyContinue |
           Where-Object { $_.LastWriteTime -ge $startedAt.AddSeconds(-5) } |
           Sort-Object LastWriteTime -Descending)
# Exit code 2 from backup-windows.ps1 does NOT mean there is no backup. It means
# the database dump is good and kept, but the attachment FILES live outside the
# database and could not be copied. Reading that as "no backup" was a refusal
# with a false reason: a council that has set ATTACHMENT_STORAGE (RUNBOOK 7.3)
# would be told "No backup was produced" with a perfectly good .dump sitting in
# backups\, and could never upgrade again without editing this script by hand.
# There is no -Attachments or -AcceptIncomplete switch to pass through from here,
# so the exit code is the only thing that can tell the two apart.
# refresh-test-windows.ps1 draws the same distinction in the same way.
if ($backupCode -notin @(0, 2) -or $fresh.Count -eq 0) {
  Bad '  No backup was produced.'
  Bad '  NOTHING HAS BEEN CHANGED - the database is exactly as it was, and the old'
  Bad '  folder is untouched. Read the messages above; the usual causes are'
  Bad '  PostgreSQL not running, a wrong password in local-config.ps1, or pg_dump'
  Bad '  not being on this PC.'
  Bad '  Start the old system again from the old folder and try later.'
  Stop-Here 'an upgrade without a backup has no rollback, so it does not start'
}
$backupFile = $fresh[0].FullName
Good "  Backup taken: $backupFile"
if ($backupCode -eq 2) {
  # Said here, at the moment the rollback point is being established, because
  # this is the last point at which somebody can decide not to go ahead.
  Warn '  THE ROLLBACK POINT IS THE DATABASE ONLY.'
  Warn '  This backup covers the database. It does NOT cover the attachment files,'
  Warn '  which are stored outside it on this install and could not be copied (the'
  Warn '  messages above say why). Rolling back from it would put the rows back and'
  Warn '  leave every photograph, certificate and document pointing at a file that'
  Warn '  is not there.'
  Warn '  If the attachment store is backed up separately and to the same point in'
  Warn '  time, that is fine and this is only a note. If it is not, stop now and'
  Warn '  sort that out first. RUNBOOK section 7.3.'
}

$migrationsBefore = Get-MigrationCount
if ($migrationsBefore -lt 0) { Say '  (Could not read the migration count before upgrading.)' }
else { Say "  Migrations applied before upgrade: $migrationsBefore" }

# The rollback record is written NOW, before anything is changed, so it exists
# even if the migration step is what fails.
$state = [ordered]@{
  upgradedAt       = (Get-Date).ToString('o')
  oldFolder        = $old
  newFolder        = $newPath
  oldBuild         = $oldBuild
  newBuild         = $newBuild
  backupFile       = $backupFile
  migrationsBefore = $migrationsBefore
  hadServices      = $hadServices
  keyring          = $keyFile
  host             = $env:COMPUTERNAME
  status           = 'in-progress'
}
$state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
try { $state | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupDir 'last-upgrade.json') -Encoding UTF8 } catch { }
Say "  Rollback record: $statePath"

# =============================================================================
# 7. Apply the new build's migrations and any new reference data
# =============================================================================
Head '[7/8] Bringing the database up to this build'

# Which seed profile? It decides only what happens to seeds this build ADDS -
# everything already applied is skipped by schema_migrations. Getting it wrong on
# a real council means invented ratepayers appearing in a live register, so the
# safe answer is the default and the question is asked in those words.
$cleanInstall = $true
if ($Demo) { $cleanInstall = $false }
elseif (-not $Clean) {
  Say '  Was the install you are upgrading a real council install, or an evaluation'
  Say '  with the sample Armidale data in it?'
  Say '    1. Real council   - reference data only (default)'
  Say '    2. Evaluation     - sample data included'
  $pick = Read-Host '  1 or 2'
  if ($pick -eq '2') { $cleanInstall = $false }
}
if ($cleanInstall) { Say '  Profile: real council (reference data only).' }
else { Say '  Profile: evaluation (sample data included).' }

Push-Location -LiteralPath (Join-Path $root 'db')
& node run.js migrate
$migrateCode = $LASTEXITCODE
if ($migrateCode -ne 0) {
  Pop-Location
  Bad '  A MIGRATION FAILED.'
  Bad '  Each migration runs in its own transaction, so the one that failed was rolled'
  Bad '  back - but migrations before it have been applied and there is no way to undo'
  Bad '  them. The database is now between two builds.'
  Bad ''
  Bad '  DO NOT start either build against it. Roll back instead:'
  Bad '      Rollback.bat'
  Bad "  which restores $backupFile and puts you back on $oldBuild."
  Stop-Here 'the database is part-migrated - roll back'
}
if ($cleanInstall) { & node run.js seed --clean } else { & node run.js seed }
$seedCode = $LASTEXITCODE
Pop-Location
if ($seedCode -ne 0) {
  Bad '  Loading reference data failed. The schema is up to date but some reference'
  Bad '  data may be missing. Read the error above.'
  Bad '  If you cannot resolve it, roll back with:  Rollback.bat'
  Stop-Here 'reference data did not load'
}
Good '  Database is up to date.'

# =============================================================================
# 8. Start the new build, and prove it
# =============================================================================
Head '[8/8] Starting the new build'

$state.status = 'migrated'
$state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8

if ($hadServices) {
  # Note for a council coming from a pre-ai-nlu-2026-08-27e build: the step
  # above removed real Windows services, and this step registers SCHEDULED TASKS
  # in their place. That is the change, and it is deliberate - see SERVICE.md.
  Say '  Registering the boot-time tasks, pointed at this folder.'
  $inbat = Join-Path $root 'Install-Service.bat'
  & cmd.exe /c ('"' + $inbat + '" < NUL')
  Start-Sleep -Seconds 5
} else {
  Say '  Start the system now from THIS folder:'
  Say "    $newPath\Start.bat"
  Say "    $newPath\Start-Resident-App.bat"
  Say '  (or set them to start at boot, so they come back after a reboot:'
  Say '   right-click Install-Service.bat and choose Run as administrator).'
  Read-Host '  Press Enter once it is started'
}

$verified = Invoke-Verification $newBuild $migrationsBefore

if ($verified) { $state.status = 'verified' } else { $state.status = 'unverified' }
$state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
try { $state | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupDir 'last-upgrade.json') -Encoding UTF8 } catch { }

Write-Host ''
Say '  ------------------------------------------------------------'
if ($verified) {
  Good "   Upgraded: $oldBuild  ->  $newBuild"
  Say  '   Now, in the app: sign in, open a register you use every day, and check'
  Say  '   the most recent records you expect are there.'
  Say  ''
  Say  "   KEEP the old folder ($old) and the backup"
  Say  "   ($backupFile) for at least a week."
  Say  '   Together they are your rollback; separately, neither is.'
  Say  '   To go back:  Rollback.bat'
  Say  ''
  # Said unconditionally, and phrased so a council it does not apply to can see
  # that at once. Migration 0250 sets must_change_password on the shipped
  # "gloria" account while it still has the password printed in the
  # documentation, so on those systems the very next sign-in reaches the
  # change-password screen and nothing else. That is the right outcome and it is
  # also a surprise, and an unexplained surprise straight after an upgrade reads
  # as the upgrade having broken sign-in.
  Say  '   ONE THING YOU MAY MEET AT THE NEXT SIGN-IN. If this system still signs in'
  Say  '   as "gloria" with the password printed in the documentation, it will now ask'
  Say  '   for a new password before it will do anything else. That is this build'
  Say  '   taking a published password out of service, not a fault. Nothing else about'
  Say  '   the account has changed, and a council that has already chosen its own'
  Say  '   password will see no difference.'
} else {
  Warn '   The upgrade ran but did NOT verify. Read the messages above.'
  Warn '   Re-check with:  Upgrade.bat -VerifyOnly'
  Warn '   Go back with:   Rollback.bat'
}
Say '  ------------------------------------------------------------'
Write-Host ''
