# =============================================================================
# Property System - one-time setup against YOUR existing PostgreSQL.
# Double-click Setup.bat to run this (it launches this script for you).
#
# It asks for your PostgreSQL connection details (your password is entered
# privately and never displayed), verifies the connection, creates the database,
# loads the schema and data, and prepares the server.
#
# NOTHING IS DOWNLOADED TO INSTALL LGERP OR TO RUN IT. The server, the website
# and every runtime dependency ship inside this package, already built. Setup
# works with the network cable out and so does using the system afterwards,
# which is the point: the PC that holds a council's rates register is usually
# the one that is not allowed on the internet.
#
# One exception, said here because this file is where the claim is made: the MAP
# BACKDROP. Screens that draw a map fetch the mapping library and the map tiles
# from the internet. Without a connection those screens still work and still
# show the council's own data; after about twenty seconds the map area says
# plainly that the backdrop could not be loaded, rather than sitting blank.
# Nothing else in the product needs the internet.
#
# Usage:
#   Setup.bat                  ask which kind of install this is
#   Setup.bat -Demo            evaluation: load the sample council data
#   Setup.bat -Clean           real council: reference data only, empty registers
# =============================================================================
param(
  # Explicitly choosing here means an unattended or scripted run never has to
  # answer a prompt, and never silently gets the wrong one.
  [switch]$Demo,
  [switch]$Clean,
  # Build the TEST environment beside the production one, rather than the
  # production one. See the block below.
  [switch]$Test,
  # Build the TRAINING environment: a third install, for a training room or for
  # patch and integration testing, protected exactly as the test one is.
  [switch]$Training
)
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

# =============================================================================
# PRODUCTION, OR THE TEST ENVIRONMENT BESIDE IT?
# =============================================================================
# A council needs somewhere to rehearse an upgrade, a rates run or a
# notification campaign - and that rehearsal is only worth anything against a
# copy of real data. So there are two complete installs on this machine, side by
# side, each with its own database, its own ports and its own configuration file,
# and BOTH CAN RUN AT ONCE.
#
#                          production            test
#   configuration          local-config.ps1      local-config-test.ps1
#   API                    :3000                 :3100
#   staff website          :5173                 :5273
#   resident app           :8081                 :8181
#   launcher               Start.bat             Start-Test.bat
#   database               (as you name it)      the same name + _TEST
#
# A THIRD ENVIRONMENT, TRAINING (Setup-Training.bat, -Training), sits beside
# both for a training room, or for patch and integration testing while the test
# environment holds a rehearsal. It is protected in exactly the same way:
#
#                          training
#   configuration          local-config-training.ps1
#   API / website / app    :3200 / :5373 / :8281
#   launcher               Start-Training.bat
#   database               LGERP_TRAINING
#   refreshed by           Refresh-Training.bat
#
# The one thing that makes the test install SAFE is LGERP_ENVIRONMENT=test in
# its configuration file. With it set, that API will not send an email, a text
# message, a push alert or a payment-gateway call - because a test environment
# is a copy of production, and exercising a reminder run in a copy of production
# is four thousand residents being contacted by a system that was never meant to
# talk to anybody.
#
# It is written INTO THE CONFIGURATION FILE rather than into the database, and
# that is deliberate: the test database is a restored copy of the production one,
# so anything stored inside it arrives saying "production".
#
# NOTE THE DEFAULT. Without -Test this writes NO LGERP_ENVIRONMENT at all, and
# absent means production. A system that quietly stopped sending would be its
# own disaster, so the safe-looking default is the wrong one here.
# =============================================================================
if ($Test -and $Training) {
  Write-Host "`nChoose one: -Test or -Training, not both." -ForegroundColor Red
  exit 1
}
# $isTestInstall means "not production": every protection below applies to the
# training install exactly as it does to the test one. Only the names, ports
# and launchers differ, and they come from the lines after it.
$isTrainingInstall = [bool]$Training
$isTestInstall = [bool]$Test -or $isTrainingInstall
$envName       = if ($isTrainingInstall) { 'training' } elseif ($isTestInstall) { 'test' } else { 'production' }
$configName    = if ($isTrainingInstall) { 'local-config-training.ps1' } elseif ($isTestInstall) { 'local-config-test.ps1' } else { 'local-config.ps1' }
$apiPort       = if ($isTrainingInstall) { 3200 } elseif ($isTestInstall) { 3100 } else { 3000 }
$webPort       = if ($isTrainingInstall) { 5373 } elseif ($isTestInstall) { 5273 } else { 5173 }
$residentPort  = if ($isTrainingInstall) { 8281 } elseif ($isTestInstall) { 8181 } else { 8081 }
$envLabel      = if ($isTrainingInstall) { 'TRAINING' } elseif ($isTestInstall) { 'TEST' } else { 'PRODUCTION' }
$launcher      = if ($isTrainingInstall) { 'Start-Training.bat' } elseif ($isTestInstall) { 'Start-Test.bat' } else { 'Start.bat' }
$refresher     = if ($isTrainingInstall) { 'Refresh-Training.bat' } else { 'Refresh-Test.bat' }

Write-Host "===================================================" -ForegroundColor Magenta
Write-Host " Property System - Setup (using your PostgreSQL)"    -ForegroundColor Magenta
if ($isTestInstall) {
  Write-Host " $envLabel ENVIRONMENT - nothing sent from it will"  -ForegroundColor Yellow
  Write-Host " reach a resident."                                 -ForegroundColor Yellow
}
Write-Host "===================================================" -ForegroundColor Magenta

if ($Demo -and $Clean) {
  Write-Host "`nChoose one: -Demo or -Clean, not both." -ForegroundColor Red
  exit 1
}

# A test install with no production install beside it is almost always somebody
# who has run the wrong launcher, and it would leave the council with a system
# that cannot send anything and no explanation on any screen. Warned, not
# refused: rehearsing an install before the real one is a legitimate thing to do.
if ($isTestInstall -and -not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Host "`n  Note: there is no production install on this computer yet (no local-config.ps1)." -ForegroundColor Yellow
  Write-Host "  This will build the $envLabel environment only. Nothing it sends will reach anybody." -ForegroundColor Yellow
  Write-Host "  If you meant to install the real system, close this and run Setup.bat instead.`n"   -ForegroundColor Yellow
}

# =============================================================================
# Dependency handling.
#
# WHAT CHANGED, AND WHY
# This used to run `npm install` three times, and it deleted package-lock.json
# first. Both were wrong:
#
#   * `npm install` needs the internet. On an air-gapped council PC Setup failed
#     at step one with ETIMEDOUT and the product could not be installed at all,
#     which quietly made "everything is delivered offline" untrue.
#
#   * Deleting the lock file meant npm resolved fresh versions on every install,
#     so the tree a council ended up running was not the tree that passed our
#     release gate. Different software, same zip.
#
# The package now ships the production dependencies already installed
# (`db\node_modules`, `apps\api\node_modules`), built by package.sh from the
# committed lock files. Setup verifies them and moves on.
#
# ABOUT THAT LOCK FILE, AND THE OLD "not a valid Win32 application" ERROR
# The comment that used to sit here said the lock file was deleted because one
# generated on another operating system caused that error. That error means
# Windows was handed a binary built for a different platform - it can only come
# from a NATIVE addon (a compiled .node file). It is a real failure mode, but it
# is not one this product can have: every production dependency of `db` and
# `apps\api` is pure JavaScript. There is no .node file, no binding.gyp and no
# node-gyp anywhere in either tree, and no package in either lock file carries an
# `os` or `cpu` constraint, so a tree resolved on Linux and a tree resolved on
# Windows contain exactly the same files. package.sh re-proves that on every
# build and refuses to package if it ever stops being true. The lock files are
# therefore kept and shipped, and deleting them only ever cost us reproducibility.
# =============================================================================

# Cheap, reliable completeness check for a vendored tree.
#
# The failure being caught is a broken copy, not a hostile one: a download that
# stopped short, an extractor that gave up, an antivirus that took one file. Left
# undetected that shows up as MODULE_NOT_FOUND in the middle of the council's
# first real request. Comparing the file count and total bytes against the
# manifest written at packaging time catches every missing or truncated file for
# the price of one directory walk, and requiring each top-level dependency then
# proves the tree actually LOADS rather than merely being the right size.
function Test-VendoredTree($treePath, $expected, $label) {
  $dir = Join-Path $root $treePath
  if (-not (Test-Path -LiteralPath $dir)) { return "missing entirely" }

  $files = @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue)
  $count = $files.Count
  $bytes = 0; foreach ($f in $files) { $bytes += $f.Length }

  if ($count -ne $expected.files) { return "has $count files, expected $($expected.files) - the copy is incomplete" }
  if ($bytes -ne $expected.bytes) { return "is $bytes bytes, expected $($expected.bytes) - a file is truncated or altered" }

  # Prove it loads. `node -e "require('x')"` run from the package's own folder
  # resolves exactly the way the server will resolve it at run time.
  $pkgDir = Split-Path -Parent $dir
  foreach ($m in $expected.requires) {
    $probe = "require('" + $m + "')"
    Push-Location -LiteralPath $pkgDir
    node -e $probe 2>&1 | Out-Null
    $code = $LASTEXITCODE
    Pop-Location
    if ($code -ne 0) { return "is present but '$m' will not load" }
  }
  return $null   # $null means healthy
}

# Fallback for the case where the vendored modules genuinely are not there (an
# old zip, or a folder somebody has pruned). This is the ONLY path that touches
# the network, and it says so plainly instead of failing with a stack trace.
function Install-DepsOnline($dir, $label) {
  Write-Host "      Downloading $label dependencies from the internet..." -ForegroundColor Yellow
  Push-Location -LiteralPath $dir
  # `npm ci` installs EXACTLY what the lock file says, so even this fallback
  # produces the tested tree rather than today's newest versions. The lock file
  # is never deleted.
  if (Test-Path -LiteralPath 'package-lock.json') { npm ci --omit=dev --no-audit --no-fund }
  else { npm install --omit=dev --no-audit --no-fund }
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) {
    Write-Host "`n$label dependencies could not be downloaded (npm exit code $code)." -ForegroundColor Red
    Write-Host "Look at the npm error just above:" -ForegroundColor Red
    Write-Host "  * anything about network / proxy / ETIMEDOUT / ECONNREFUSED  ->  this PC has"   -ForegroundColor Yellow
    Write-Host "      no internet access. It should not need any: get a complete LGERP.zip"        -ForegroundColor Yellow
    Write-Host "      (one whose db\node_modules folder is present) and run Setup again."         -ForegroundColor Yellow
    Write-Host "  * 'ENOSPC' or 'no space left on device'  ->  free up disk space on your"        -ForegroundColor Yellow
    Write-Host "      C: drive, then run Setup again."                                            -ForegroundColor Yellow
    exit 1
  }
}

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

# 1. Check Node.js is installed, and that it is new enough to run this build
$nodev = $null
try { $nodev = (node --version) } catch { }
if (-not $nodev) {
  Write-Host "`nNode.js is not installed." -ForegroundColor Red
  Write-Host "Please install the 'LTS' version from https://nodejs.org then run Setup again."
  exit 1
}
$nodeOk = Test-VersionAtLeast $nodev $NodeFloor
if ($nodeOk -eq $false) {
  Write-Host "`nNode.js $(([string]$nodev).Trim()) is too old to run this build of LGERP." -ForegroundColor Red
  Write-Host "LGERP needs Node.js $NodeFloor or later. Install the current 'LTS' version from"  -ForegroundColor Red
  Write-Host "https://nodejs.org, then CLOSE this window, open a new one and run Setup again"   -ForegroundColor Red
  Write-Host "(a window opened before the install still has the old version on its PATH)."      -ForegroundColor Red
  Write-Host "Nothing has been written to any database." -ForegroundColor Red
  exit 1
}
if ($null -eq $nodeOk) {
  Write-Host "`nNode.js answered '$(([string]$nodev).Trim())', which this script could not read as a version." -ForegroundColor Yellow
  Write-Host "Setup will carry on. LGERP needs Node.js $NodeFloor or later, so if the server will not"        -ForegroundColor Yellow
  Write-Host "start at the end of this, run 'node --version' and check that number first."                     -ForegroundColor Yellow
}
Write-Host "Node.js detected: $nodev`n"

# 2. Check the shipped dependencies, for every tree at once, before anything is
#    written to a database. A package that is broken should be found now.
Write-Host "[1/4] Checking the software in this package..."
$manifestPath = Join-Path $root 'vendor-manifest.json'
$vendored = $false
if (Test-Path -LiteralPath $manifestPath) {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $problems = @()
  foreach ($t in $manifest.trees) {
    # Every tree in the manifest is now one Setup genuinely needs - db and
    # apps/api. There used to be a third, service/, carrying the node-windows
    # helper, and it was skipped here because Setup must not refuse to run over
    # a package only Install-Service.bat uses. That tree is gone entirely:
    # node-windows vendors winsw.exe and sudo.exe, Windows Defender deleted a
    # customer's download of LGERP.zip over them, and service/ now contains
    # nothing but Node standard-library JavaScript.
    $why = Test-VendoredTree $t.path.Replace('/', '\') $t "$($t.path)"
    if ($why) { $problems += "  $($t.path) $why" }
  }
  if ($problems.Count -eq 0) {
    $vendored = $true
    Write-Host "      Everything needed is already in this folder - nothing to download." -ForegroundColor Green
  } else {
    Write-Host "`nThis copy of LGERP is incomplete:" -ForegroundColor Red
    $problems | ForEach-Object { Write-Host $_ -ForegroundColor Red }
    Write-Host ""
    Write-Host "  That normally means the download or the unzip did not finish. Delete this"  -ForegroundColor Yellow
    Write-Host "  folder, unzip LGERP.zip again (right-click the ZIP file itself and choose"  -ForegroundColor Yellow
    Write-Host "  'Extract All' - do not open the ZIP and drag files out of it), then run"    -ForegroundColor Yellow
    Write-Host "  Setup again."                                                               -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  If your antivirus quarantined something, that will do it too."              -ForegroundColor Yellow
    exit 1
  }
} else {
  Write-Host "      This package does not ship its dependencies (no vendor-manifest.json)." -ForegroundColor Yellow
  Write-Host "      Falling back to downloading them, which needs an internet connection."  -ForegroundColor Yellow
  Install-DepsOnline "$root\db" "database-tools"
}

# The pre-built server and website are checked here too, for the same reason:
# find a broken package before touching the council's database, not after.
# Both of these name the file they looked for. See the note on the same check in
# start-windows.ps1: "it is missing" with no path is a message a council cannot
# act on except by downloading the package again.
if (-not (Test-Path -LiteralPath "$root\apps\api\dist\main.js")) {
  Write-Host "`nThe pre-built server is missing from this package. It should be this file:" -ForegroundColor Red
  Write-Host "  $root\apps\api\dist\main.js"                                             -ForegroundColor Red
  Write-Host "Check whether that file exists. If it does not, use the latest build zip"     -ForegroundColor Red
  Write-Host "and run Setup again."                                                         -ForegroundColor Red
  exit 1
}
if (-not (Test-Path -LiteralPath "$root\apps\web\dist\index.html")) {
  Write-Host "`nThe pre-built website is missing from this package. It should be this file:" -ForegroundColor Red
  Write-Host "  $root\apps\web\dist\index.html"                                          -ForegroundColor Red
  Write-Host "Check whether that file exists. If it does not, use the latest build zip"      -ForegroundColor Red
  Write-Host "and run Setup again."                                                          -ForegroundColor Red
  exit 1
}
if (-not $vendored) { Install-DepsOnline "$root\apps\api" "server" }

# =============================================================================
# 3. Which kind of install is this?
#
# Setup used to load the demonstration data unconditionally, so a council's live
# property register began life containing ten invented Armidale properties, their
# invented ratepayers, forty invented service requests and a resident portal
# account whose password is printed in the documentation. That is fine for an
# evaluation and unacceptable for a register that is about to hold real people.
# =============================================================================
$cleanInstall = $false
if ($Clean) { $cleanInstall = $true }
elseif ($Demo) { $cleanInstall = $false }
else {
  Write-Host "`n[2/4] What is this installation for?"
  Write-Host "  1. Evaluation / demonstration - loads sample properties, ratepayers, requests"
  Write-Host "     and staff records so every screen has something in it."
  Write-Host "  2. Real council use - loads only the reference data the system needs"
  Write-Host "     (service types, fees, rating categories, award rules). Every register"
  Write-Host "     starts EMPTY, ready for your own data."
  $answer = Read-Host "  Enter 1 or 2 [1]"
  if ($answer -eq '2') { $cleanInstall = $true }
}
$profileName = if ($cleanInstall) { "CLEAN (real council use - no sample data)" } else { "DEMONSTRATION (sample data included)" }
Write-Host "`n      Install type: $profileName" -ForegroundColor Cyan

# =============================================================================
# The council's own name.
#
# A fresh install is called "Demo Regional Council", and that name is printed on
# every rate notice, certificate, invoice, letter and receipt this system
# produces. It is the first item on the go-live checklist, and on a real council
# install it is the one thing that is certainly wrong before anybody has signed
# in even once. Asking here costs one line and one Enter; not asking means the
# system is handed over wearing somebody else's name.
#
# ONLY on a clean install. A demonstration database SHOULD stay called Demo
# Regional Council - that is what tells an evaluator, on every screen and every
# printed page, that none of it is real.
#
# The council CODE is deliberately NOT asked for. It is the tenant key: it is in
# the connection registry, it is the code every client sends with each request,
# and it is part of the encryption of every stored secret - the mail password,
# the single sign-on client secret and every staff second-factor seed. Setting it
# is a deployment change, not a text box, and it is offered inside the product
# (Administration - Council Identity) while the system is still empty, where the
# consequences can be explained. See apps\api\src\config\council-identity.service.ts.
# =============================================================================
$councilName = ''
if ($cleanInstall) {
  Write-Host "`n      What is this council called? It is printed on every rate notice,"
  Write-Host "      certificate, invoice, letter and receipt this system produces."
  $councilName = (Read-Host "  Council name [set it later in the system]").Trim()
  if ($councilName -and $councilName.Length -lt 3) {
    Write-Host "      That is too short to be a council name - it will be left for now." -ForegroundColor Yellow
    $councilName = ''
  }
}

# 4. Ask for PostgreSQL connection details
Write-Host "`nEnter your PostgreSQL details. Press Enter to accept the [default]."
$pgHost = Read-Host "  Host [localhost]";    if (-not $pgHost) { $pgHost = "localhost" }
$pgPort = Read-Host "  Port [5432]";         if (-not $pgPort) { $pgPort = "5432" }
$pgUser = Read-Host "  Username [postgres]"; if (-not $pgUser) { $pgUser = "postgres" }
# The test environment gets its OWN database, and the default name says so out
# loud. Two environments sharing a database would be one environment - and the
# one they would share is the council's live register.
$dbDefault = if ($isTrainingInstall) { "LGERP_TRAINING" } elseif ($isTestInstall) { "LGERP_TEST" } else { "LGERP" }
$dbName = Read-Host "  Database name to create/use [$dbDefault]"; if (-not $dbName) { $dbName = $dbDefault }

# 5. Password loop with a real connection test (fixes wrong-password / special chars)
$connected = $false
for ($try = 1; $try -le 5 -and -not $connected; $try++) {
  $pgPassSecure = Read-Host "  PostgreSQL password" -AsSecureString
  $pgPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pgPassSecure))

  # EscapeDataString is the correct encoder for URI components (space -> %20,
  # and it also makes the value safe inside JSON / the config file).
  $u = [Uri]::EscapeDataString($pgUser)
  $p = [Uri]::EscapeDataString($pgPass)
  $DatabaseUrl = "postgres://${u}:${p}@${pgHost}:${pgPort}/${dbName}"
  $env:DATABASE_URL = $DatabaseUrl

  Write-Host "      Testing the connection & creating the database if needed..."
  Push-Location -LiteralPath "$root\db"
  # The OUTPUT is captured, not just the exit code.
  #
  # createdb.js exits 1 for every failure it can have, and Setup used to read
  # that one number as "wrong password". So a PC with no PostgreSQL on it, or
  # with the PostgreSQL service stopped, was asked for the password FIVE TIMES
  # and then told to check the password - while createdb.js had been printing
  # `connect ECONNREFUSED 127.0.0.1:5432` each time, which says something
  # completely different and says it precisely. The version floor check that
  # would have noticed runs only after a successful connect, so nothing earlier
  # in Setup looks at whether PostgreSQL is there at all.
  #
  # $ErrorActionPreference is lowered across the call on purpose: with 2>&1 a
  # native command's standard error becomes error records, and under 'Stop' that
  # is a terminating error, which would replace this whole diagnosis with a
  # stack trace.
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $dbOutput = (& node createdb.js 2>&1 | Out-String)
  $code = $LASTEXITCODE
  $ErrorActionPreference = $prevEap
  Pop-Location
  if ($dbOutput.Trim()) { Write-Host ("      " + $dbOutput.Trim()) }

  # Nothing is listening. This is not a password problem and must never be
  # reported as one: the operator would go and reset a password that was right.
  $notListening = $dbOutput -match 'ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|getaddrinfo'
  if ($code -ne 0 -and $notListening) {
    Write-Host ""
    Write-Host "  NOTHING IS ANSWERING AT ${pgHost} ON PORT ${pgPort}." -ForegroundColor Red
    Write-Host "  This is NOT a password problem. Your password was never tried, because" -ForegroundColor Red
    Write-Host "  there was nothing there to try it against." -ForegroundColor Red
    Write-Host ""
    Write-Host "  PostgreSQL is either not installed on this computer, or its Windows"
    Write-Host "  service is not running. Check which:"
    Write-Host ""
    Write-Host "     1. Press Start, type  services  and open 'Services'."
    Write-Host "     2. Look for  postgresql-x64-16  (the number is the version you"
    Write-Host "        installed, so it may read 15 or 17)."
    Write-Host "     3. If it is there and its status is not 'Running', right-click it"
    Write-Host "        and choose Start. Then run Setup.bat again."
    Write-Host "     4. If it is not in that list at all, PostgreSQL is not installed."
    Write-Host "        Install it from https://www.postgresql.org/download/windows/"
    Write-Host "        and run Setup.bat again. LGERP needs version $PgFloor or later."
    Write-Host ""
    Write-Host "  If PostgreSQL is on ANOTHER computer, run Setup again and give its"
    Write-Host "  name or address at the Host question instead of localhost, and check"
    Write-Host "  that a firewall is not blocking port ${pgPort}."
    Write-Host ""
    # Asking four more times for a password that is not the problem wastes the
    # operator's afternoon and teaches them to distrust the message.
    exit 1
  }

  if ($code -eq 0) { $connected = $true }
  else {
    Write-Host "  Could not log in to PostgreSQL (usually a wrong password). Try again." -ForegroundColor Yellow
  }
}
if (-not $connected) {
  Write-Host "`nStill could not connect. Check the PostgreSQL username, password and port," -ForegroundColor Red
  Write-Host "then run Setup again. Your database and its data are not affected by this."   -ForegroundColor Red
  exit 1
}

# 5b. Is that PostgreSQL new enough?
#
# Asked here, one line after the connection is proved and one line before the
# schema is loaded, because that is the only moment when the answer is both
# knowable and still free. A council on PostgreSQL 14 used to get as far as
# migration 0046, which declares a unique index NULLS NOT DISTINCT, and then a
# syntax error in the middle of a schema load, with no way back except dropping
# the database.
$pgVersion = Get-PostgresServerVersion "$root\db"
$pgOk = Test-VersionAtLeast $pgVersion $PgFloor
if ($pgOk -eq $false) {
  Write-Host "`nPostgreSQL $pgVersion is too old for this build of LGERP." -ForegroundColor Red
  Write-Host "LGERP needs PostgreSQL $PgFloor or later, and every release is tested on $PgTested. Two of" -ForegroundColor Red
  Write-Host "its unique indexes are declared NULLS NOT DISTINCT, which PostgreSQL $PgFloor introduced,"  -ForegroundColor Red
  Write-Host "so on this server the schema would stop loading part way through."                         -ForegroundColor Red
  Write-Host ""
  Write-Host "Install PostgreSQL $PgTested from https://www.postgresql.org/download/windows/ and run"     -ForegroundColor Red
  Write-Host "Setup again. No tables have been created, so the database '$dbName' is still empty and"     -ForegroundColor Red
  Write-Host "can be dropped or reused as you prefer."                                                    -ForegroundColor Red
  exit 1
}
if ($null -eq $pgOk) {
  Write-Host "      PostgreSQL did not answer with a version this script could read."                  -ForegroundColor Yellow
  Write-Host "      Setup will carry on. LGERP needs PostgreSQL $PgFloor or later, so if the schema"   -ForegroundColor Yellow
  Write-Host "      load below fails, check the server version before anything else."                  -ForegroundColor Yellow
} elseif ((Compare-VersionParts (Get-VersionParts $pgVersion) (Get-VersionParts $PgTested)) -lt 0) {
  # Old enough to work, older than the one every release is tested against. Said
  # once and plainly rather than refused, because the product genuinely runs on it.
  Write-Host "      PostgreSQL $pgVersion will run this build, but every LGERP release is tested"      -ForegroundColor Yellow
  Write-Host "      against PostgreSQL $PgTested. Plan the PostgreSQL upgrade before this system"      -ForegroundColor Yellow
  Write-Host "      carries the council's real data."                                                  -ForegroundColor Yellow
} else {
  Write-Host "      PostgreSQL $pgVersion detected."
}

# 6. Load schema + data
Write-Host "`n[3/4] Loading the schema and $(if ($cleanInstall) { 'reference data' } else { 'sample data' })..."
# Seed 0106 stamps the database with the environment it was loaded into, reading
# this variable through db/run.js. The stamp is a SECOND OPINION, not the source
# of truth (a copy of production arrives carrying production's stamp) - the API
# sends nothing unless the server's configuration AND the stamp both say
# production, which is what catches a server pointed at the wrong database.
if ($isTestInstall) { $env:LGERP_ENVIRONMENT = $envName } else { Remove-Item Env:\LGERP_ENVIRONMENT -ErrorAction SilentlyContinue }
Push-Location -LiteralPath "$root\db"
node run.js migrate; if ($LASTEXITCODE -ne 0) { Pop-Location; Write-Host "Schema load failed." -ForegroundColor Red; exit 1 }
if ($cleanInstall) { node run.js seed --clean } else { node run.js seed }
if ($LASTEXITCODE -ne 0) { Pop-Location; Write-Host "Data load failed." -ForegroundColor Red; exit 1 }

# Name the council, if one was given. Deliberately NOT fatal: a system that is
# loaded and working but still called Demo Regional Council is a five-second fix
# in Administration - Council Identity, and the go-live checklist says so in
# those words. Failing the whole install over it would be the wrong trade.
if ($councilName) {
  node set-council-name.js "$councilName"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "      The council name could not be set. Set it in Administration - Council Identity." -ForegroundColor Yellow
  }
}
Pop-Location

# 7. Prepare the server. It ships PRE-BUILT (apps\api\dist) with its runtime
#    dependencies already in apps\api\node_modules, so there is nothing to do
#    here except say so.
Write-Host "`n[4/4] Server and website are pre-built and ready (nothing to install)." -ForegroundColor Green

# 8. Save local settings for the Start script (stays on this PC only)
$registry = '[{"code":"DEMO","connectionString":"' + $DatabaseUrl + '"}]'
$config = "`$env:DATABASE_URL = '$DatabaseUrl'`r`n" +
          "`$env:DEFAULT_COUNCIL = 'DEMO'`r`n" +
          "`$env:TENANT_REGISTRY = '$registry'`r`n"

# ---- WHICH ENVIRONMENT THIS INSTALL IS -------------------------------------
#
# Written ONLY for the test install. A production install carries no
# LGERP_ENVIRONMENT at all, because absent means production and every install
# that already exists in the field is exactly that.
#
# This one line is what stops the test environment contacting four thousand
# residents: with it set, that API refuses to send an email, a text message, a
# push alert or a payment-gateway call, at the socket, before any code that
# forgot to ask can reach the network.
#
# The ports are written down too, so the two installs cannot collide: the test
# API listens on 3100 and its website tells the browser to talk to 3100, which
# is what lets both systems be open in one browser at the same time without
# either of them answering for the other.
if ($isTestInstall) {
  $config += "`$env:LGERP_ENVIRONMENT = '$envName'`r`n" +
             "`$env:PORT = '$apiPort'`r`n" +
             "`$env:LGERP_API_PORT = '$apiPort'`r`n"
}

# ---- THE OTHER ENVIRONMENT'S ADDRESS, FOR THE SIGN-IN SCREEN (11 November) --
#
# The staff sign-in screen offers "Sign in to the test environment instead" on
# production, and "Go to production instead" on test, when it knows the other
# system's staff web address. On one PC the two sit side by side, so the
# addresses are known: production's website is :5173 and test's is :5273. On a
# real server, set these to the addresses staff actually use (for example
# https://staff-test.council.nsw.gov.au) and restart the API.
if ($isTestInstall -and -not $isTrainingInstall) {
  $config += "`$env:LGERP_PRODUCTION_STAFF_URL = 'http://localhost:5173'`r`n"
  $prodCfg = Join-Path $root 'local-config.ps1'
  if ((Test-Path -LiteralPath $prodCfg) -and -not (Select-String -LiteralPath $prodCfg -Pattern 'LGERP_TEST_STAFF_URL' -Quiet)) {
    Add-Content -LiteralPath $prodCfg -Value "`$env:LGERP_TEST_STAFF_URL = 'http://localhost:5273'"
  }
} elseif (-not $isTestInstall) {
  if (Test-Path -LiteralPath (Join-Path $root 'local-config-test.ps1')) {
    $config += "`$env:LGERP_TEST_STAFF_URL = 'http://localhost:5273'`r`n"
  } else {
    $config += "# `$env:LGERP_TEST_STAFF_URL = 'http://localhost:5273'   (uncomment once Setup-Test has been run)`r`n"
  }
}

# ---- THE EDRMS DROP FOLDER, WRITTEN COMMENTED OUT --------------------------
#
# A council that already runs an EDRMS is fed by LGERP writing each captured
# document, plus its metadata, into a folder that system's ingestion already
# watches. The folder is declared HERE and is never typed on a screen: the
# writer runs as the server rather than as the person at the browser, and a path
# arriving from a browser would be arbitrary file write on the council's machine.
#
# It is written COMMENTED OUT and it must stay that way until somebody has a real
# folder to put in it. Setup does not know where the council's ingestion folder
# is and must not invent one: LGERP deliberately does not create a drop folder,
# so a guessed path is reported as unusable on every screen that mentions it -
# and a guess that happens to exist is worse than one that does not.
#
# THE TRAP WORTH KNOWING: this file is rewritten from scratch every time Setup
# runs, so a folder typed in here survives an upgrade (which copies the file) and
# does NOT survive a re-run of Setup. That is the same trap that put the network
# settings in local-network.ps1. See EDRMS.md.
$config += "# ---------------------------------------------------------------`r`n" +
           "# EDRMS drop folder: the folder your EDRMS's own ingestion watches.`r`n" +
           "# Uncomment the line below, set it to a folder that ALREADY EXISTS,`r`n" +
           "# and restart the API. Several folders are separated with ';'.`r`n" +
           "# Leaving it empty or commented out does not switch anything on.`r`n" +
           "# A TEST install must name a DIFFERENT folder from production's:`r`n" +
           "# a drop folder is claimed by one environment and refuses the other.`r`n" +
           "# Setup does not invent this path. See EDRMS.md.`r`n" +
           "# `$env:EDRMS_DROP_ROOTS = 'D:\edrms-in'`r`n"

# ---- WHERE THE ATTACHMENT FILES LIVE, WRITTEN COMMENTED OUT ----------------
#
# Same shape as EDRMS_DROP_ROOTS above and the same trap, and it needs the
# warning more than EDRMS does because there is nowhere else these two can live.
# The product reads them straight off the process environment (there is no .env
# loader in the API and never has been), and on Windows the process environment
# is whatever this file put there. So local-config.ps1 IS the setting.
#
# THE COST OF LOSING THEM IS NOT AN ERROR AT SETUP. A re-run of Setup deletes
# these lines, everything keeps working, and the failure surfaces at the NEXT
# NIGHTLY BACKUP: backup-windows.ps1 no longer knows where the attachment store
# is, cannot copy it, and starts exiting 2 every night. RUNBOOK section 7.3.
$config += "# ---------------------------------------------------------------`r`n" +
           "# Attachment storage: where uploaded files are KEPT.`r`n" +
           "# The default is inside the database, which needs no setting at all`r`n" +
           "# and makes one dump the whole backup. Only set these if you have`r`n" +
           "# deliberately moved the files out. RUNBOOK section 7.3.`r`n" +
           "#`r`n" +
           "# A line you add here by hand is CARRIED ACROSS when Setup is run`r`n" +
           "# again, and Setup prints anything it could not carry. It was not`r`n" +
           "# always so: these lines used to be deleted silently, and the first`r`n" +
           "# thing anybody noticed was the nightly backup starting to fail.`r`n" +
           "# `$env:ATTACHMENT_STORAGE = 'filesystem'`r`n" +
           "# `$env:ATTACHMENT_DIR = 'D:\lgerp-attachments'`r`n"

# ---- ENCRYPTING THE ATTACHMENT BYTES, WRITTEN COMMENTED OUT ----------------
#
# ATTACHMENT_ENCRYPTION appeared in no .ps1 and no .bat in this package, so the
# only way to switch it on was to add a line to this file by hand - and until the
# carry-forward below existed, re-running Setup then deleted that line without
# saying so. The council would go on believing their documents were encrypted
# while every new upload was written in the clear.
#
# It is written COMMENTED OUT and must stay that way, for a stronger reason than
# EDRMS_DROP_ROOTS has. Switching this on creates a risk that does not exist
# while it is off: from that moment the keyring is the only thing that can read
# the council's documents, and a product that is extracted from a zip must not
# take that decision on behalf of somebody who has never been told the keyring
# exists. The one-sentence trade is on the line above the setting, where the
# person about to uncomment it will read it.
#
# The real path is written into the comment where this machine knows it, rather
# than the %PROGRAMDATA% placeholder, because "copy this file" is only an
# instruction somebody can follow if it names a file they can paste into Explorer.
#
# Built by joining strings rather than with Join-Path, deliberately. This is a
# Windows path being written into a COMMENT, not a path being used, and
# Join-Path asks the provider about the drive: on anything that is not Windows
# it throws "cannot find drive C", which under the $ErrorActionPreference
# = 'Stop' at the top of this file would end Setup rather than a comment line.
$keyringPathHint = if ($env:PROGRAMDATA) { $env:PROGRAMDATA.TrimEnd('\') + '\LGERP\secret-keyring.json' }
                   else { '%PROGRAMDATA%\LGERP\secret-keyring.json' }
$config += "# ---------------------------------------------------------------`r`n" +
           "# Encrypt the BYTES of every attachment (photos, certificates,`r`n" +
           "# scanned documents) as well as the rows. THE TRADE, IN ONE`r`n" +
           "# SENTENCE: switching this on means a stolen database dump or a`r`n" +
           "# stolen backup folder holds no readable documents, and it means`r`n" +
           "# that losing the keyring file loses every document, for good.`r`n" +
           "# There is no recovery path and no reset.`r`n" +
           "#`r`n" +
           "# So do these two things, in this order, and not the other order:`r`n" +
           "#   1. copy $keyringPathHint somewhere`r`n" +
           "#      safe and separate from your database backups, and write`r`n" +
           "#      down where you put it in the line below;`r`n" +
           "#   2. then uncomment the setting, restart, and convert the`r`n" +
           "#      existing files from Administration - Encryption & Storage.`r`n" +
           "# RUNBOOK section 7.1.`r`n" +
           "# `$env:ATTACHMENT_ENCRYPTION = 'on'`r`n" +
           "#`r`n" +
           "# Where that off-machine copy of the keyring lives, in your own`r`n" +
           "# words. Nothing reads the value except the go-live checklist,`r`n" +
           "# which cannot check a safe or a USB stick and does not pretend`r`n" +
           "# to: setting this is you stating that the copy exists.`r`n" +
           "# `$env:LGERP_KEYRING_BACKUP_LOCATION = 'USB in the Records office safe, labelled LGERP-KEY'`r`n" +
           "#`r`n" +
           "# ENCRYPTION AT REST (WP18.03). PostgreSQL does not encrypt its own`r`n" +
           "# files: the disk holding the database, the attachment folder and`r`n" +
           "# the backup folder must be encrypted (BitLocker, or the host's`r`n" +
           "# volume encryption). Say what you used here; the go-live checklist`r`n" +
           "# fails until you do, and cannot check it for you.`r`n" +
           "# `$env:LGERP_DISK_ENCRYPTION = 'BitLocker on C: and D:, XTS-AES 256'`r`n" +
           "#`r`n" +
           "# Encrypt every nightly backup with AES-256-GCM (Restore opens them).`r`n" +
           "# `$env:LGERP_BACKUP_ENCRYPT = '1'`r`n"

# ---- THE TEST ENVIRONMENT'S ALLOWED HOSTS, WRITTEN COMMENTED OUT -----------
#
# Test installs only. The outbound guard blocks every network connection a test
# environment makes, which is the whole point of it, and the refusal it prints
# tells the operator to add the host to LGERP_TEST_ALLOW_HOSTS in this file.
# Without this block that instruction lands in a file Setup-Test.bat rewrites
# from scratch, so the council's own GIS tile server would be blocked again
# after any re-run, with nothing on any screen connecting the two events.
if ($isTestInstall) {
  $config += "# ---------------------------------------------------------------`r`n" +
             "# Hosts this TEST environment is allowed to reach, separated by ','.`r`n" +
             "# Everything else is blocked at the socket, on purpose - that block`r`n" +
             "# is what stops a copy of the council's data emailing real people.`r`n" +
             "# Add only internal services with nothing to send: a GIS tile`r`n" +
             "# server, a read-only lookup. NEVER a mail, SMS, push or payment`r`n" +
             "# host. The refusal message names the host it stopped.`r`n" +
             "#`r`n" +
             "# IF YOU SET THIS, WRITE IT DOWN SOMEWHERE ELSE TOO. Re-running`r`n" +
             "# Setup-Test rewrites this whole file and this line would go with`r`n" +
             "# it, and the symptom is a service that quietly stops working.`r`n" +
             "# `$env:LGERP_TEST_ALLOW_HOSTS = 'gis.council.internal,lookup.council.internal'`r`n"
}

# =============================================================================
# WHAT SOMEBODY TYPED INTO THIS FILE BY HAND, AND WHAT BECOMES OF IT.
# =============================================================================
# This is the defect underneath every "IF YOU SET THIS, WRITE IT DOWN SOMEWHERE
# ELSE TOO" warning above, and it deserved a fix rather than another warning.
#
# The product reads its settings straight off the process environment - there is
# no .env loader in the API and never has been - so on Windows this file IS the
# settings. Five of them can only be set by editing it: EDRMS_DROP_ROOTS,
# ATTACHMENT_STORAGE, ATTACHMENT_DIR, ATTACHMENT_ENCRYPTION and, on a test
# install, LGERP_TEST_ALLOW_HOSTS. Every one of them was deleted, without a word,
# by the next run of Setup. local-network.ps1 exists precisely because the
# network settings hit this and needed somewhere safer to live.
#
# WHICH OF THE TWO FIXES THIS IS, AND WHY. Setup could either preserve the lines
# or print them and let the operator paste them back. It does the first, and
# falls back to the second for anything it cannot preserve safely, because
# "here are eleven lines, type them in again" is a step somebody performs at
# 6pm on a Friday and gets wrong.
#
# IT IS ONLY SAFE BECAUSE OF WHAT IT REFUSES TO CARRY.
#
#   * A setting Setup ITSELF writes is never carried. Setup has just asked for a
#     database, a user and a password; carrying the previous DATABASE_URL or
#     TENANT_REGISTRY over the top of the answers would point the new install at
#     the old database, which is the worst thing in this file by a distance. The
#     owned list is derived from the text Setup just built rather than typed out
#     here, so a setting added to Setup in future is excluded automatically
#     instead of being carried by an out-of-date list.
#   * Only a whole-line `$env:NAME = 'value'` assignment is carried, and it is
#     carried VERBATIM - never re-quoted, so nothing can be mangled on the way
#     through. Anything else in the file is somebody's own PowerShell, and this
#     script will not move code it has not understood. It is printed instead.
#   * A commented-out line stays commented out, because it is an example rather
#     than a setting. The examples above are re-written by this run anyway.
#
# AND WHAT IT SAYS OUT LOUD. Three things are reported at the end of Setup: what
# was carried, what Setup has just changed back to its own value (which is how a
# council finds out their hand-edited DEFAULT_COUNCIL is DEMO again), and any
# line that was not recognised, printed in full so it can be pasted back.
function Get-CarriedSettings([string] $Path, [string[]] $Owned) {
  $carried = @(); $replaced = @(); $unknown = @()
  if (Test-Path -LiteralPath $Path) {
    # `'` inside a single-quoted PowerShell string is written `''`, so the value
    # pattern has to allow the doubled pair or a password with an apostrophe in
    # it reads as unrecognised and gets dropped from the carry.
    $assign = '^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*((''(?:[^'']|'''')*'')|("[^"]*"))\s*(#.*)?$'
    foreach ($raw in @(Get-Content -LiteralPath $Path)) {
      $line = $raw.Trim()
      if (-not $line) { continue }
      if ($line.StartsWith('#')) { continue }
      # The dot-source Setup writes at the end of the file, which it is about to
      # write again. Carrying it would give the new file two of them.
      if ($line -match 'local-network\.ps1') { continue }
      $m = [regex]::Match($line, $assign)
      if (-not $m.Success) { $unknown += $line; continue }
      if ($Owned -contains $m.Groups[1].Value) { $replaced += $line; continue }
      $carried += $line
    }
  }
  return [pscustomobject]@{ Carried = $carried; Replaced = $replaced; Unrecognised = $unknown }
}

# The settings this run of Setup owns, read out of the text it has just built so
# the two can never disagree. `(?m)^` means a commented example is not a claim of
# ownership, which is what makes an uncommented ATTACHMENT_DIR carry across.
$ownedSettings = @([regex]::Matches($config, '(?m)^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=') |
                   ForEach-Object { $_.Groups[1].Value })
$previousConfig = Get-CarriedSettings "$root\$configName" $ownedSettings

if ($previousConfig.Carried.Count) {
  $config += "# ---------------------------------------------------------------`r`n" +
             "# Carried across from the previous $configName by Setup on`r`n" +
             "# $(Get-Date -Format 'yyyy-MM-dd HH:mm'). These lines were added by hand and Setup`r`n" +
             "# does not own them, so it puts them back rather than deleting them.`r`n"
  foreach ($line in $previousConfig.Carried) { $config += ($line + "`r`n") }
}

          # Network and certificate settings live in their OWN file, pulled in
          # here. Re-running Setup replaces this file wholesale, so anything
          # written into it by Configure-Network.bat would be silently lost the
          # next time somebody re-ran Setup - and the loss would show up as the
          # secure front door quietly reverting to plain HTTP. The file is
          # optional: a single-machine install never creates one.
$config += "if (Test-Path -LiteralPath `"`$PSScriptRoot\local-network.ps1`") { . `"`$PSScriptRoot\local-network.ps1`" }`r`n"
# UTF8, not ASCII.
#
# -Encoding ASCII replaces every character outside 7-bit ASCII with a question
# mark, silently, on write. That is fine for the lines Setup itself builds and
# wrong for the lines it CARRIES: a council whose attachment folder is
# D:\Documents Numerises (with accents on the e letters) got `D:\Documents Num?ris?s` written back into their own
# configuration file, the API then pointed at a folder that does not exist, and
# the first anybody heard of it was the next nightly backup reporting the
# attachment store as unreachable. The same applies to a database password with
# an accent in it, which is a connection that stops working for no visible
# reason.
#
# PowerShell 5.1 writes UTF8 with a byte order mark. That is wanted here rather
# than tolerated: without one, 5.1 reads a UTF-8 file back as ANSI and the
# accented characters come back as mojibake instead. Dot-sourcing handles the
# mark, every reader in the product handles it (service\run-service.js strips it
# explicitly, because Node hands it back as a character), and nothing in this
# file requires the output to be ASCII.
Set-Content -LiteralPath "$root\$configName" -Value $config -Encoding UTF8

# Now say what happened to the old file, every time, whether or not anything was
# carried. Silence here is the whole defect being fixed.
if ($previousConfig.Carried.Count -or $previousConfig.Replaced.Count -or $previousConfig.Unrecognised.Count) {
  Write-Host "`n  ------------------------------------------------------------"
  Write-Host "   $configName already existed, and Setup has rewritten it."
  if ($previousConfig.Carried.Count) {
    Write-Host "   These settings were yours, and have been KEPT:" -ForegroundColor Green
    foreach ($line in $previousConfig.Carried) { Write-Host "     $line" -ForegroundColor Green }
  }
  if ($previousConfig.Replaced.Count) {
    # The one that bites hardest is DEFAULT_COUNCIL and TENANT_REGISTRY: a
    # council that changed its council code by hand, as the go-live checklist
    # tells them to, is back on DEMO after this and everything that reads the
    # council row by code quietly finds nothing.
    Write-Host "   These were set by Setup itself, so they now hold the answers" -ForegroundColor Yellow
    Write-Host "   you gave this time. The previous lines were:"                 -ForegroundColor Yellow
    foreach ($line in $previousConfig.Replaced) { Write-Host "     $line" -ForegroundColor Yellow }
    Write-Host "   If any of those was a deliberate change, make it again now."  -ForegroundColor Yellow
  }
  if ($previousConfig.Unrecognised.Count) {
    Write-Host "   These lines are not settings Setup can move safely, so they"  -ForegroundColor Yellow
    Write-Host "   are NOT in the new file. Copy them back in if you still want" -ForegroundColor Yellow
    Write-Host "   them:"                                                        -ForegroundColor Yellow
    foreach ($line in $previousConfig.Unrecognised) { Write-Host "     $line" -ForegroundColor Yellow }
  }
  Write-Host "  ------------------------------------------------------------"
}

Write-Host "`n==================================================="  -ForegroundColor Green
Write-Host " Setup complete!"                                       -ForegroundColor Green
Write-Host " Install type: $profileName"                            -ForegroundColor Green
Write-Host " Environment : $envLabel"                               -ForegroundColor Green
if ($isTestInstall) {
  Write-Host " Now double-click $launcher to run it."               -ForegroundColor Green
} else {
  Write-Host " Now double-click Start.bat to run the system."       -ForegroundColor Green
}
Write-Host "===================================================`n"  -ForegroundColor Green

if ($isTestInstall) {
  Write-Host " THIS IS THE $envLabel ENVIRONMENT."                                       -ForegroundColor Yellow
  Write-Host "   * A pink band across the top of every screen says so, on the staff app" -ForegroundColor Yellow
  Write-Host "     and on the resident app, and it cannot be closed."                    -ForegroundColor Yellow
  Write-Host "   * NOTHING it sends will reach a real person: no email, no text"         -ForegroundColor Yellow
  Write-Host "     messages, no push alerts and no card payments. Everything it would"   -ForegroundColor Yellow
  Write-Host "     have sent is counted, and Administration - System Health can tell"    -ForegroundColor Yellow
  Write-Host "     you how many."                                                        -ForegroundColor Yellow
  Write-Host "   * It runs on its own ports, so it can be open at the same time as the"  -ForegroundColor Yellow
  Write-Host "     real system: API $apiPort, staff site $webPort, resident app $residentPort." -ForegroundColor Yellow
  Write-Host "   * To fill it with a copy of the real data, run $refresher.`n"            -ForegroundColor Yellow
}

if ($cleanInstall) {
  # Say this out loud, every time, on the install that matters. The registers are
  # empty by design; the administrator account is not, and its password is in the
  # product's own documentation.
  Write-Host " This is a CLEAN install:"                                              -ForegroundColor Cyan
  Write-Host "   * Properties, customers, requests, employees and the rates ledger"   -ForegroundColor Cyan
  Write-Host "     are all EMPTY. There is no sample data anywhere in this database." -ForegroundColor Cyan
  Write-Host "   * Service types, fees, rating categories, permit types, award rules" -ForegroundColor Cyan
  Write-Host "     and the other reference lists ARE loaded."                         -ForegroundColor Cyan
  # The published password is now a one-way door on a clean install. Seed 0082
  # only clears must_change_password inside a demonstration fence, so on this
  # profile the flag stays set and AuthGuard lets that first session reach the
  # change-password screen and nothing else. Said here, in advance, because a
  # forced password change nobody was expecting reads as a broken install.
  Write-Host "   * Sign in as 'gloria' with the password from the documentation. The"  -ForegroundColor Yellow
  Write-Host "     system will ask you to choose a new one before it lets you do"      -ForegroundColor Yellow
  Write-Host "     anything else, and that is deliberate: the published password is"   -ForegroundColor Yellow
  Write-Host "     public knowledge and must not be the one guarding real records."    -ForegroundColor Yellow
  Write-Host "     Have somebody ready to write the new password down safely.`n"       -ForegroundColor Yellow
} else {
  Write-Host " This is a DEMONSTRATION install: it contains invented properties,"  -ForegroundColor Cyan
  Write-Host " ratepayers, requests and staff, and a resident portal login whose"  -ForegroundColor Cyan
  Write-Host " password is published. Do not use this database for real council"   -ForegroundColor Cyan
  Write-Host " information - re-run Setup and choose the clean install for that.`n" -ForegroundColor Cyan
}
