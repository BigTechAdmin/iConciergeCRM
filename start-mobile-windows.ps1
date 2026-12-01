# =============================================================================
# LGERP Resident app - start it (Windows).
# Double-click Start-Mobile.bat to run this.
#
# Auto-detects your computer's IP, installs the app's dependencies the first
# time, and starts Expo. Then press  i  (iOS - needs a Mac) or  a  (Android
# emulator), or scan the QR code with the Expo Go app on your phone (same Wi-Fi).
#
# The LGERP API must be running on this computer first (double-click Start.bat).
# =============================================================================
$ErrorActionPreference = 'Stop'
# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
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

# The Expo window is a window on somebody's desk like any other, so it says which
# environment it belongs to. Read out of local-config.ps1 the same way every
# other launcher reads it; a missing file leaves it empty, which is PRODUCTION.
$envName = ''
$cfgLine = Select-String -LiteralPath "$root\local-config.ps1" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success) { $envName = $m.Groups[1].Value.Trim() }
}
Set-WindowTitle (Get-WindowTitle $envName 'MOBILE APP')

Set-Location -LiteralPath "$root\apps\mobile"

# Sanity: Node must be installed.
try { node -v | Out-Null } catch {
  Write-Host "Node.js was not found. Please install it from https://nodejs.org first." -ForegroundColor Red
  Read-Host "Press Enter to close"; exit 1
}

Write-Host "Starting the LGERP Resident app..." -ForegroundColor Magenta
node scripts/start.js
