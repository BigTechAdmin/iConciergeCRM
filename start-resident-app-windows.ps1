# =============================================================================
# LGERP Resident app - open it on THIS computer (no Expo, no install).
# Double-click Start-Resident-App.bat to run this.
#
# This serves the pre-built resident app with a tiny built-in Node server, so it
# starts instantly and cannot fail on a missing dependency. It is the same app as
# the Expo/Start-Mobile route, just served as a ready-made web build - the
# reliable way to open it on this computer.
#
# Start the main system first (double-click Start.bat) so the API is running.
# To stop later: close the "RESIDENT APP" window.
#
# ON A COUNCIL SERVER, USE Install-Service.bat INSTEAD. This window has to be
# reopened after every reboot, and when somebody forgets, nothing looks wrong:
# staff sign in, the API answers, /health is green, and residents simply cannot
# reach the app until a person notices. "LGERP Resident App" starts at boot as a
# SCHEDULED TASK - not a Windows service; SERVICE.md explains why, and the short
# version is that the service wrapper the old mechanism shipped got a customer's
# download deleted by antivirus. It is given the same brand environment this
# window is - through local-brand.ps1, never local-config.ps1. See SERVICE.md.
# =============================================================================
$ErrorActionPreference = 'Stop'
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

# Which environment this computer's REAL resident app belongs to.
#
# This launcher deliberately does not dot-source local-config.ps1 - that file
# holds DATABASE_URL, and a static file server has no business holding the
# council's database password. Reading one line back out of it with
# Select-String is a different thing entirely, and it is how start-windows.ps1,
# backup-windows.ps1 and restore-windows.ps1 all read the same setting.
#
# A missing local-config.ps1 leaves $envName empty, which is PRODUCTION, which
# is the right answer: an install with no LGERP_ENVIRONMENT is the real system.
$envName = ''
$cfgLine = Select-String -LiteralPath "$root\local-config.ps1" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success) { $envName = $m.Groups[1].Value.Trim() }
}
$envTag = Get-EnvironmentTag $envName
Set-WindowTitle (New-WindowTitle $envTag 'RESIDENT START')

# The path is named. See the note on the same check in start-windows.ps1.
if (-not (Test-Path -LiteralPath "$root\apps\mobile\dist\index.html")) {
  Write-Host "The pre-built resident app is missing. It should be this file:" -ForegroundColor Red
  Write-Host "  $root\apps\mobile\dist\index.html" -ForegroundColor Red
  Write-Host "Check whether that file exists. If it does not, use the latest build zip"  -ForegroundColor Red
  Write-Host "(extract it fresh) and try again."                                         -ForegroundColor Red
  Read-Host "Press Enter to close"; exit 1
}

Write-Host "Starting the LGERP Resident app..." -ForegroundColor Magenta

# -----------------------------------------------------------------------------
# THE COUNCIL'S BRAND
#
# This window used to be started with NO environment at all - Set-Location, then
# node serve.cjs. serve.cjs has read LGERP_COUNCIL_NAME since the manifest work
# and nothing could ever set it: this launcher deliberately does not dot-source
# local-config.ps1, because that file holds DATABASE_URL, and a static file
# server has no business holding the council's database password. A setting only
# the code knows about is a setting that does not exist.
#
# There are now two ways in, and they are different tools for different people:
#
#   * brand.json, beside apps\mobile\serve.cjs, is the one a COUNCIL uses. It is
#     the primary channel and it needs nothing from this file - somebody in
#     Communications edits it in Notepad, restarts, and the server window prints
#     back what it read. It is the same file, with the same keys, that brands the
#     staff app, so a council writes their colour down once.
#
#   * local-brand.ps1, loaded below when it exists, is the one an IT department
#     or a scripted install uses. Separate from local-config.ps1 for the reason
#     above, and separate from local-network.ps1 for the same reason again -
#     that file holds METRICS_TOKEN, the download-ticket secret and the
#     certificate password, none of which belong in a process that serves static
#     files to the public. This one holds LGERP_BRAND_COLOUR, LGERP_COUNCIL_NAME,
#     LGERP_COUNCIL_SHORT_NAME and LGERP_BRAND_LOGO and nothing else. It also
#     survives a re-run of Setup.bat, which rewrites local-config.ps1 wholesale -
#     the same argument configure-network.ps1 makes for keeping network settings
#     out of that file.
#
# Loaded into the CHILD window only, so nothing here changes what any other
# launcher sees, and a missing file is silently fine.
# -----------------------------------------------------------------------------
$brandCmd = ""
if (Test-Path -LiteralPath "$root\local-brand.ps1") { $brandCmd = ". '$rootQ\local-brand.ps1'; " }

# -----------------------------------------------------------------------------
# THROW AWAY YESTERDAY'S ANSWER BEFORE ASKING TODAY'S QUESTION.
#
# serve.cjs writes the port it actually got to .runtime-port and deletes the file
# when it exits. That deletion is an exit handler, and an exit handler does not
# run when the process is HARD KILLED - which is exactly how the previous server
# usually goes, because port-guard.cjs stops it with `taskkill /PID /T /F`. So
# the file routinely outlives the server that wrote it.
#
# The loop below polls every 500 ms and takes the first number it finds, and a
# freshly started serve.cjs takes longer than that to write its own, so a stale
# file is what gets read. The browser then opens on a port this app is not on,
# which looks exactly like the resident app being broken.
$portFile = "$root\apps\mobile\.runtime-port"
Remove-Item -LiteralPath $portFile -Force -ErrorAction SilentlyContinue

# Resident-app window: serve the pre-built app with the built-in Node server.
#
# The title is the FIRST statement in that window, before the brand file is
# loaded and long before node starts, so the window is labelled while it is
# still starting up. It goes on the CHILD because the child is the window that
# stays open all day; this launcher window closes when the browser opens.
$appTitle = New-WindowTitle $envTag 'RESIDENT APP'
$appCmd = "try { `$Host.UI.RawUI.WindowTitle = '$appTitle' } catch { }; " + $brandCmd +
          "Set-Location -LiteralPath '$rootQ\apps\mobile'; " +
          "Write-Host 'LGERP - RESIDENT APP (leave this window open)' -ForegroundColor Green; node serve.cjs"
Start-Process powershell -ArgumentList "-NoExit","-NoProfile","-Command",$appCmd

Write-Host "`nA 'RESIDENT APP' window is opening."
Write-Host "Give it a few seconds, then your browser will open to the app."

# Which port did it actually get? Usually 8081, but if another program already
# had that port the server steps aside onto the next free one and writes the real
# answer to .runtime-port. Opening a hardcoded 8081 in that case would show the
# OTHER program's page, which looks exactly like the resident app being broken.
$port = 8081
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path -LiteralPath $portFile) {
    $read = (Get-Content -LiteralPath $portFile -Raw).Trim()
    if ($read -match '^\d+$') { $port = [int]$read; break }
  }
}

$url = "http://localhost:$port"
Start-Process $url
Write-Host "`nIf the page is blank, wait a few seconds and refresh." -ForegroundColor Yellow
Write-Host "The resident app is at  $url" -ForegroundColor Green
Write-Host "(Make sure the main system is running too - Start.bat.)" -ForegroundColor Yellow
Read-Host "Press Enter to close this window (the RESIDENT APP window stays open)"
