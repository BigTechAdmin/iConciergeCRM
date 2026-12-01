# =============================================================================
# LGERP - start the system behind the secure front door.
#
# Double-click Start-Secure.bat to run this. Run Setup.bat once, then
# Configure-Network.bat once, before using it.
#
# This is Start.bat's counterpart for a council that has put LGERP on the
# network. It opens FOUR windows instead of two:
#
#     SERVER          the API                         127.0.0.1:3000
#     WEBSITE         the staff app                   127.0.0.1:5173
#     RESIDENT APP    the resident app                127.0.0.1:8081
#     SECURE ACCESS   the front door                  0.0.0.0:443 (and :80)
#
# and the only one of the four that anything outside this computer can reach is
# the last one.
#
# -----------------------------------------------------------------------------
# THE TWO SETTINGS THAT ONLY EXIST HERE, AND WHY THEY ARE NOT IN A FILE
# -----------------------------------------------------------------------------
# TRUST_PROXY tells the API to believe the X-Forwarded-For header when it decides
# who a request came from - which is what its rate limits key on. Set that with
# nothing actually in front, and any client can put any address in that header
# and walk straight through every limit, including the one on sign-in attempts.
#
# HOST=127.0.0.1 tells the API to listen on the loopback interface only.
#
# The two are set TOGETHER, here, in the API's own child process, and are never
# written to local-network.ps1. So the API that believes the header is by
# construction an API that nothing off this machine can talk to, and plain
# Start.bat - which loads the same settings file - never gets either.
#
# That is the whole safety argument, and it works because it is structural: there
# is no file anybody can edit to end up with the dangerous half on its own.
# =============================================================================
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
# Doubled-up for single quotes before it goes into the command strings below.
# Those strings put the path inside single quotes and hand the result to a new
# PowerShell window, so an install folder containing an apostrophe
# (C:\Users\O'Brien\LGERP) closed the quote early, left the rest of the line
# unterminated, and the child window died instantly with a parse error.
$rootQ = $root.Replace("'", "''")

# -----------------------------------------------------------------------------
# WHICH ENVIRONMENT IS THIS, SAID IN THE TASKBAR
# -----------------------------------------------------------------------------
# A council runs the test system and the real one on the same desks, so four or
# five console windows sit side by side in one taskbar all day. Until now the
# only place the environment was written down was a line INSIDE the window, and
# the taskbar button - the thing somebody actually clicks - said nothing at all.
#
# So every window a launcher opens is titled with its environment FIRST:
#
#     PRODUCTION - LGERP SERVER
#     TEST - LGERP SERVER
#     NOT LIVE (TSET) - LGERP SERVER
#
# The environment leads because a taskbar button truncates the END of a title.
# "LGERP SERVER (TEST)" and "LGERP SERVER (PRODUCTION)" are the same button.
#
# PRODUCTION IS LABELLED TOO, POSITIVELY. A blank title is not a signal: it is
# indistinguishable from an old build, a stale shortcut, or a window somebody
# opened by hand. An absence can never be allowed to mean "this is the real
# system", because an absence is also what a broken label looks like.
#
# THE THREE ANSWERS MIRROR apps\api\src\config\environment.ts, and the asymmetry
# there is the whole design:
#
#   nothing set at all      -> PRODUCTION. Every install in the field carries no
#                              LGERP_ENVIRONMENT and every one of them is real.
#                              Setup.bat writes no such line; only Setup-Test.bat
#                              writes one.
#   a word that means live  -> PRODUCTION.
#   anything else           -> NOT PRODUCTION, named by what it says. A value
#                              this code does not recognise is a TYPO, and the
#                              safe reading of a typo is "not the real system",
#                              so it gets NOT LIVE and never a production title.
#                              Guessing the other way is the guess that sends
#                              four thousand emails.
#
# This block is duplicated word for word in every launcher that opens a window,
# for the same reason the LGERP_ENVIRONMENT reader is: a launcher must not
# depend on another file having been dot-sourced first, and a launcher that
# fails to load is a council that cannot start. db\pslogic.ps1 pulls the
# functions out of every copy with the PowerShell parser, evaluates them, and
# fails if any two copies differ by a character, so they cannot drift.
# -----------------------------------------------------------------------------
function Get-EnvironmentTag([string] $Raw) {
  $v = ([string]$Raw).Trim().ToLowerInvariant() -replace '[^a-z0-9 _-]', ''
  $v = ($v -replace '\s+', ' ').Trim()
  if ($v.Length -gt 32) { $v = $v.Substring(0, 32) }
  if (-not $v) { return 'PRODUCTION' }
  if (@('production', 'prod', 'prd', 'live') -contains $v) { return 'PRODUCTION' }
  $known = @{
    'test' = 'TEST'; 'tst' = 'TEST'; 'uat' = 'UAT';
    'staging' = 'STAGING'; 'stage' = 'STAGING';
    'training' = 'TRAINING'; 'train' = 'TRAINING';
    'sandpit' = 'SANDPIT'; 'sandbox' = 'SANDBOX';
    'dev' = 'DEVELOPMENT'; 'development' = 'DEVELOPMENT';
    'preprod' = 'PRE-PRODUCTION'; 'pre-production' = 'PRE-PRODUCTION'
  }
  if ($known.ContainsKey($v)) { return $known[$v] }
  $short = $v.ToUpperInvariant()
  if ($short.Length -gt 12) { $short = $short.Substring(0, 12) }
  return ('NOT LIVE (' + $short + ')')
}

# The one place a title is spelled out. Environment, then the product, then
# which window this is, and nothing else: a taskbar button is about twenty
# characters wide and every character spent here is one the environment loses.
function New-WindowTitle([string] $Tag, [string] $Window) {
  return ($Tag + ' - LGERP ' + $Window)
}
function Get-WindowTitle([string] $Raw, [string] $Window) {
  return (New-WindowTitle (Get-EnvironmentTag $Raw) $Window)
}

# Never fatal. A host with no raw UI (a remote runspace, a scheduled task with
# its output redirected) throws on this property, and nothing about starting
# LGERP may depend on being able to set a window title.
function Set-WindowTitle([string] $Title) {
  try { $Host.UI.RawUI.WindowTitle = $Title } catch { }
}

function Write-Do($t)   { Write-Host "  $t" }
function Write-Warn($t) { Write-Host "  $t" -ForegroundColor Yellow }
function Write-Good($t) { Write-Host "  $t" -ForegroundColor Green }
function Write-Bad($t)  { Write-Host "  $t" -ForegroundColor Red }

Write-Host ''
Write-Host 'Starting LGERP with secure (https) access...' -ForegroundColor Magenta
Write-Host ''

# ---- Prerequisites, each with the exact thing to do about it -----------------
if (-not (Test-Path -LiteralPath "$root\local-config.ps1")) {
  Write-Bad 'Setup has not been run on this computer yet.'
  Write-Do  'Double-click Setup.bat first.'
  Read-Host '  Press Enter to close'; exit 1
}
if (-not (Test-Path -LiteralPath "$root\local-network.ps1")) {
  Write-Bad 'Secure access has not been set up yet.'
  Write-Do  'Right-click Configure-Network.bat and choose "Run as administrator".'
  Write-Do  'It will find or create your certificate and ask what address people will type.'
  Write-Host ''
  Write-Do  'If LGERP is only used on this computer, use Start.bat instead - you do not'
  Write-Do  'need any of this.'
  Read-Host '  Press Enter to close'; exit 1
}
# The path is named. See the note on the same check in start-windows.ps1.
if (-not (Test-Path -LiteralPath "$root\apps\web\dist\index.html")) {
  Write-Bad 'The pre-built website is missing from this package.'
  Write-Bad "It should be this file: $root\apps\web\dist\index.html"
  Write-Do  'Check whether that file exists. If it does not, use the latest build zip and run Setup.bat.'
  Read-Host '  Press Enter to close'; exit 1
}

# Load both settings files into THIS process, so we can read the addresses and
# hand each child exactly what it needs.
. "$root\local-config.ps1"
. "$root\local-network.ps1"

# Which environment the four windows belong to, taken from the value that has
# just been loaded rather than read back out of the file with a regex. This
# launcher is the one script that legitimately dot-sources local-config.ps1, so
# $env:LGERP_ENVIRONMENT here is exactly what the API child will resolve - there
# is nothing closer to the truth available before the API answers.
#
# Set on this window immediately, before the elevation check, before the port
# files and long before the four windows open, so a window that is still
# starting up is already labelled.
$envTag = Get-EnvironmentTag $env:LGERP_ENVIRONMENT
Set-WindowTitle (New-WindowTitle $envTag 'SECURE START')

$residentHost = $env:LGERP_RESIDENT_HOST
$staffHost    = $env:LGERP_STAFF_HOST
$staffPort    = if ($env:LGERP_STAFF_PORT) { [int]$env:LGERP_STAFF_PORT } else { 443 }
$residentPort = if ($env:LGERP_RESIDENT_PORT) { [int]$env:LGERP_RESIDENT_PORT } else { 443 }
# The port is only written into the address when it is not the default one, so
# the URL we print is the URL a person would actually type.
$residentUrl  = if ($residentPort -eq 443) { "https://$residentHost/" } else { "https://$residentHost`:$residentPort/" }
$staffUrl     = if ($staffPort -eq 443) { "https://$staffHost/" } else { "https://$staffHost`:$staffPort/" }

# Ports below 1024 need elevation on Windows. Saying so now is far better than a
# window that flashes up an EACCES and closes.
$isAdmin = $false
try {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { }
if (-not $isAdmin) {
  Write-Warn 'This window is not running as administrator, so port 443 may be refused.'
  Write-Do   'If the SECURE ACCESS window says so, close everything, right-click'
  Write-Do   'Start-Secure.bat and choose "Run as administrator".'
  Write-Host ''
}

# ---- 0. Throw away yesterday's .runtime-port files ----------------------------
#
# Each static server writes the port it actually got to .runtime-port beside
# itself and deletes the file on exit. That deletion is an exit handler, and an
# exit handler does not run when the process is HARD KILLED - which is exactly
# how the previous server usually goes, because port-guard.cjs stops it with
# `taskkill /PID /T /F`. So the file routinely outlives its writer.
#
# Wait-RuntimePort below polls every 500 ms and accepts the first number it
# finds, and a freshly started serve.cjs is slower than that first read, so a
# stale file is what gets read. In THIS launcher that is the worst version of the
# problem in the product: those two numbers are handed to the front door as the
# targets it proxies to. A stale 5173, with LGERP actually on 5174, points the
# council's own certified hostname at whatever OTHER program is on 5173, over
# their certificate, from the whole network.
#
# Deleted here, before anything is started, so each number that comes back was
# written by the server this script has just launched.
Remove-Item -LiteralPath "$root\apps\web\.runtime-port"    -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath "$root\apps\mobile\.runtime-port" -Force -ErrorAction SilentlyContinue

# ---- 1. The API ---------------------------------------------------------------
# HOST and TRUST_PROXY are set here and nowhere else. See the header.
# Each title is the FIRST statement in its window, before any settings file is
# dot-sourced and long before node starts, so all four windows are labelled while
# they are still starting up. Spelled with the same function start-windows.ps1
# uses, so a council that moves from Start.bat to Start-Secure.bat sees the same
# words in the taskbar rather than a second convention to learn.
$apiTitle   = New-WindowTitle $envTag 'SERVER'
$webTitle   = New-WindowTitle $envTag 'WEBSITE'
$resTitle   = New-WindowTitle $envTag 'RESIDENT APP'
$proxyTitle = New-WindowTitle $envTag 'SECURE ACCESS'
$apiCmd = "try { `$Host.UI.RawUI.WindowTitle = '$apiTitle' } catch { }; " +
          ". '$rootQ\local-config.ps1'; . '$rootQ\local-network.ps1'; " +
          "`$env:HOST = '127.0.0.1'; " +
          "`$env:TRUST_PROXY = '1'; " +
          "Set-Location -LiteralPath '$rootQ\apps\api'; " +
          "Write-Host 'LGERP - SERVER (leave this window open)' -ForegroundColor Green; " +
          "Write-Host 'Reachable only through the secure address.' -ForegroundColor DarkGray; " +
          "node dist/main.js"
Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-Command',$apiCmd

# ---- 2. The staff website ------------------------------------------------------
# LGERP_API_URL is set per app, from the per-app value Configure-Network wrote.
# It is not strictly required - behind the front door each app's own origin is
# also its API's origin, and both apps already work that out for themselves - but
# stating it explicitly means the apps do not have to infer anything, and it is
# what makes the one-name/two-port arrangement correct (where a page on :8443
# would otherwise guess the API was on :3000).
$webCmd = "try { `$Host.UI.RawUI.WindowTitle = '$webTitle' } catch { }; " +
          ". '$rootQ\local-network.ps1'; " +
          "`$env:HOST = '127.0.0.1'; " +
          "`$env:LGERP_API_URL = '$($env:LGERP_STAFF_API_URL)'; " +
          "Set-Location -LiteralPath '$rootQ\apps\web'; " +
          "Write-Host 'LGERP - WEBSITE (leave this window open)' -ForegroundColor Green; " +
          "node serve.cjs"
Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-Command',$webCmd

# ---- 3. The resident app -------------------------------------------------------
$resCmd = "try { `$Host.UI.RawUI.WindowTitle = '$resTitle' } catch { }; " +
          ". '$rootQ\local-network.ps1'; " +
          "`$env:HOST = '127.0.0.1'; " +
          "`$env:LGERP_API_URL = '$($env:LGERP_RESIDENT_API_URL)'; " +
          "Set-Location -LiteralPath '$rootQ\apps\mobile'; " +
          "Write-Host 'LGERP - RESIDENT APP (leave this window open)' -ForegroundColor Green; " +
          "node serve.cjs"
Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-Command',$resCmd

# ---- Wait for the static servers to say which port they actually got ----------
#
# port-guard.cjs moves a static server to the next free port when somebody else's
# program already holds the default, and it writes where it landed to
# .runtime-port. The front door must be told, or it would proxy the council's TLS
# name straight through to whatever that other program is. Same convention
# start-windows.ps1 uses to decide which page to open.
function Wait-RuntimePort($appDir, $fallback) {
  $file = Join-Path $appDir '.runtime-port'
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath $file) {
      $read = (Get-Content -LiteralPath $file -Raw).Trim()
      if ($read -match '^\d+$') { return [int]$read }
    }
  }
  return $fallback
}
Write-Do 'Waiting for the staff and resident apps to start...'
$webPort = Wait-RuntimePort "$root\apps\web"    5173
$resPort = Wait-RuntimePort "$root\apps\mobile" 8081
if ($webPort -ne 5173) { Write-Warn "The staff app is on port $webPort (5173 was taken)." }
if ($resPort -ne 8081) { Write-Warn "The resident app is on port $resPort (8081 was taken)." }

# ---- 4. The front door ---------------------------------------------------------
# The API's port is normally 3000, but a council that had a clash may have set
# PORT in local-config.ps1. Passing it through means the front door follows the
# API rather than assuming where it is.
$apiPort = if ($env:PORT) { $env:PORT } else { '3000' }
$proxyCmd = "try { `$Host.UI.RawUI.WindowTitle = '$proxyTitle' } catch { }; " +
            ". '$rootQ\local-network.ps1'; " +
            "`$env:LGERP_STAFF_TARGET_PORT = '$webPort'; " +
            "`$env:LGERP_RESIDENT_TARGET_PORT = '$resPort'; " +
            "`$env:LGERP_API_PORT_INTERNAL = '$apiPort'; " +
            "Set-Location -LiteralPath '$rootQ'; " +
            "Write-Host 'LGERP - SECURE ACCESS (leave this window open)' -ForegroundColor Green; " +
            "node proxy/proxy.cjs"
Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-Command',$proxyCmd

# ---- Wait for the API, then check the whole path end to end --------------------
#
# start-windows.ps1 waits on the API before opening a browser, for a good reason
# written up there: the static servers answer instantly and the API takes several
# seconds to reach the database, so opening too early put a connection error in
# front of the user that read like a broken product.
#
# Here we go one better and check through the FRONT DOOR rather than at the API
# directly, because that is what actually has to work. A self-signed certificate
# is not trusted by this check, deliberately: we are testing that the path is
# wired up, and telling the operator to fix trust is the certificate helper's job.
Write-Host ''
Write-Do 'Waiting for the system to finish starting...'
$healthUrl = "$($residentUrl)health"
$ready = $false
$healthBody = $null
$originalCallback = [System.Net.ServicePointManager]::ServerCertificateValidationCallback
[System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
try {
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $r = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) { $ready = $true; $healthBody = $r.Content; break }
    } catch { }
    Start-Sleep -Seconds 1
    if ($i -eq 14) { Write-Do '  still starting (normal on the first run)...' }
    if ($i -eq 39) { Write-Warn '  taking longer than usual - check the SERVER window.' }
  }
} finally {
  [System.Net.ServicePointManager]::ServerCertificateValidationCallback = $originalCallback
}

Write-Host ''
if ($ready) {
  Write-Good 'The system is up and answering on the secure address.'

  # --------------------------------------------------------------------------
  # THE TITLES WERE A GUESS. THE SERVER IS THE AUTHORITY.
  # --------------------------------------------------------------------------
  # The four titles were written from local-config.ps1 before the API had
  # booted, because a window that is still starting up has to be labelled too.
  # The API knows more: it resolves the same setting in its own process AND
  # compares it with the stamp inside the database it actually connected to, so
  # a server pointed at a database belonging to a different environment is
  # something only /health can see. A label that is wrong and silent is worse
  # than no label, because it is the one staff would have trusted.
  #
  # Said in the same words start-windows.ps1 uses. This window is retitled; the
  # four child windows cannot be reached from here, and that is stated rather
  # than papered over.
  $hSec = $null
  try { $hSec = $healthBody | ConvertFrom-Json } catch { }
  if ($hSec -and $hSec.environment) {
    $healthTag = Get-EnvironmentTag ([string]$hSec.environment)
    if ((-not $hSec.isProduction) -and $healthTag -eq 'PRODUCTION') { $healthTag = 'NOT LIVE' }
    if ($healthTag -ne $envTag) {
      Write-Host ''
      Write-Bad '----------------------------------------------------------------'
      Write-Bad ' THE WINDOW TITLES AND THE SERVER DISAGREE ABOUT THIS SYSTEM.'
      Write-Bad '----------------------------------------------------------------'
      Write-Bad "The four window titles say $envTag, read from local-config.ps1 before"
      Write-Bad 'the server had started, which is all a title can ever know.'
      Write-Bad "The server itself reports $healthTag (build $($hSec.build))."
      Write-Warn 'BELIEVE THE SERVER, NOT THE TITLES. It is the only one of the two that'
      Write-Warn 'has seen the database, and it is what decides whether anything is'
      Write-Warn 'allowed to reach a real person.'
      Write-Do   'This window has been retitled to what the server says. The other four'
      Write-Do   'cannot be retitled from here, so they still carry the wrong label.'
      Write-Do   'Close all five windows, correct local-config.ps1, and start again.'
      Write-Host ''
      Set-WindowTitle (New-WindowTitle $healthTag 'SECURE START')
    }
  }
} else {
  Write-Warn 'The secure address did not answer yet.'
  Write-Do   'Look at the SECURE ACCESS window first - it explains certificate and port'
  Write-Do   'problems in plain words. Then look at the SERVER window.'
  Write-Do   'A common cause is that this window is not running as administrator, so'
  Write-Do   'port 443 could not be opened.'
}

Write-Host ''
Write-Do 'Addresses to give people:'
Write-Good "    Residents   $residentUrl"
Write-Good "    Staff       $staffUrl"
Write-Host ''
Write-Do 'Those names must point at this computer in your DNS. Until they do, the'
Write-Do 'addresses will not open from anywhere.'
Write-Host ''
Write-Do 'To stop LGERP: close all four windows.'
Write-Host ''

# Open the staff app, since it is a staff member sitting at this machine.
try { Start-Process $staffUrl } catch { }

Read-Host '  Press Enter to close this window (the four app windows stay open)'
