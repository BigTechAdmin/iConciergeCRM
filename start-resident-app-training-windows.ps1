# =============================================================================
# LGERP Resident app - the TRAINING copy (WP18.02).
#
# The training environment's resident app, on its own port, talking to the
# training API: resident app :8281 -> API :3200. It is the test launcher with
# the training install's configuration file and ports; everything said below
# about the test copy is true of this one.
# =============================================================================
# =============================================================================
# LGERP Resident app - the TEST copy, on this computer (no Expo, no install).
# Double-click Start-Resident-App-Test.bat to run this.
#
# -----------------------------------------------------------------------------
# WHY THE RESIDENT APP NEEDS A TEST COPY OF ITS OWN, AND A BAND ON IT
# -----------------------------------------------------------------------------
# A council testing a release tests the RESIDENT experience too - that is where
# most of the product's surface is. And the test environment holds a copy of
# production, so a resident (or a staff member signing in as one) sees their own
# real rates balance, their own real service requests and their own real
# correspondence.
#
# Which produces a quiet, nasty failure: somebody reports a pothole into the copy
# and waits for a council that never heard from them, because the copy is thrown
# away at the next refresh. So the served page carries a band saying it is the
# test version and that nothing done there reaches the council. The band is
# injected by the static server rather than drawn by the app, because the app
# ships pre-built and a council has no toolchain to rebuild it with - see the
# long note in apps\mobile\serve.cjs.
#
#   production resident app :8081  -> production API :3000   (Start-Resident-App.bat)
#   test resident app       :8281  -> test API       :3200   (this)
#
# THE API PORT IS THE POINT. Without LGERP_API_PORT the app assumes 3000, which
# on a machine running both environments is the PRODUCTION API - so the "test"
# resident app would show, and edit, live resident data. That is the worst thing
# this launcher could get wrong, so the port is passed explicitly.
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
# "LGERP SERVER (TRAINING)" and "LGERP SERVER (PRODUCTION)" are the same button.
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
#                              Setup.bat writes no such line; only Setup-Training.bat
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

# The path is named. See the note on the same check in start-windows.ps1.
if (-not (Test-Path -LiteralPath "$root\apps\mobile\dist\index.html")) {
  Write-Host "The pre-built resident app is missing. It should be this file:" -ForegroundColor Red
  Write-Host "  $root\apps\mobile\dist\index.html" -ForegroundColor Red
  Write-Host "Check whether that file exists. If it does not, use the latest build zip"  -ForegroundColor Red
  Write-Host "(extract it fresh) and try again."                                         -ForegroundColor Red
  Read-Host "Press Enter to close"; exit 1
}
if (-not (Test-Path -LiteralPath "$root\local-config-training.ps1")) {
  Write-Host "The test environment has not been set up on this computer yet." -ForegroundColor Red
  Write-Host "Please double-click Setup-Training.bat first." -ForegroundColor Red
  Read-Host "Press Enter to close"; exit 1
}

Write-Host "Starting the LGERP Resident app - TRAINING environment..." -ForegroundColor Magenta

# Which environment to say it is. Read out of the test configuration file rather
# than hard-coded, so a council that named their environment "training" gets a
# band that says Training and an app that agrees with its own API.
#
# Read FIRST, before anything else this script does, because it decides what this
# window and the one below are called and a window that is still starting up has
# to be labelled too. The default is 'test' and not '' on purpose: this launcher
# only ever starts the copy, so a test configuration file that is missing the
# line still gets a test label rather than a production one.
$envName = 'test'
# Read exactly the way backup-windows.ps1 reads it, and for the reasons set out
# at length there: double quotes, a commented-out example above the real line,
# and stray spaces inside the quotes are all things a person typing this line
# does.
$cfgLine = Select-String -LiteralPath "$root\local-config-training.ps1" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success -and $m.Groups[1].Value.Trim()) { $envName = $m.Groups[1].Value.Trim() }
}
$envTag = Get-EnvironmentTag $envName
Set-WindowTitle (New-WindowTitle $envTag 'RESIDENT START')

# The brand, exactly as the production launcher loads it, and for the same
# reasons: local-brand.ps1 for an IT department, brand.json for a council. This
# window deliberately does NOT dot-source local-config-training.ps1 - a static file
# server has no business holding the database password, test or otherwise.
$brandCmd = ""
if (Test-Path -LiteralPath "$root\local-brand.ps1") { $brandCmd = ". '$rootQ\local-brand.ps1'; " }

# The window that stays open gets the same label, set as its first statement so
# it is there before node has started. Spelled with the same function the
# production resident launcher uses, so the two windows cannot be labelled to
# different conventions and teach staff that the label means nothing.
$appTitle = New-WindowTitle $envTag 'RESIDENT APP'
$appCmd = "try { `$Host.UI.RawUI.WindowTitle = '$appTitle' } catch { }; " + $brandCmd +
          "Set-Location -LiteralPath '$rootQ\apps\mobile'; " +
          "`$env:PORT = '8281'; `$env:LGERP_API_PORT = '3200'; `$env:LGERP_ENVIRONMENT = '$envName'; " +
          "Write-Host 'LGERP - RESIDENT APP (TRAINING) (leave this window open)' -ForegroundColor Magenta; node serve.cjs"
Start-Process powershell -ArgumentList "-NoExit","-NoProfile","-Command",$appCmd

Write-Host "`nA 'RESIDENT APP (TRAINING)' window is opening."

# Deliberately NOT read from .runtime-port.
#
# Both resident apps are served out of the same folder, so both write that file
# and the second one to start would overwrite the first one's answer - which
# would open the browser at the OTHER environment's app. That is precisely the
# mistake this whole feature exists to prevent, so this launcher waits for the
# port it actually asked for and says so plainly if nothing answers there.
$url = "http://localhost:8281"
$up = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -eq 200) { $up = $true; break }
  } catch { }
}
if ($up) {
  Start-Process $url
  Write-Host "`nThe TRAINING resident app is at  $url" -ForegroundColor Green
  Write-Host "It talks to the TRAINING API on port 3200. Nothing it does reaches a resident." -ForegroundColor Yellow
} else {
  Write-Host "`nNothing is answering on port 8281." -ForegroundColor Yellow
  Write-Host "Usually that means the port was already taken - look at the RESIDENT APP (TRAINING)" -ForegroundColor Yellow
  Write-Host "window, which prints the port it ended up on. Do NOT open port 8081: that is the" -ForegroundColor Yellow
  Write-Host "REAL resident app, talking to the real system." -ForegroundColor Yellow
}
Read-Host "Press Enter to close this window (the RESIDENT APP (TRAINING) window stays open)"
