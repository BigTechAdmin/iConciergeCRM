# =============================================================================
# Property System - start the server and website.
# Double-click Start.bat to run this. Run Setup.bat first (one time).
#
# Opens two windows (the server and the website) and your browser to the app.
# The website is served from its pre-built files by a tiny built-in Node server
# (no vite, nothing to install), so it starts instantly and can't fail on a
# missing dependency.
# To stop later: close those two windows.
#
# -----------------------------------------------------------------------------
# ONE SCRIPT, TWO ENVIRONMENTS
# -----------------------------------------------------------------------------
# A council runs a PRODUCTION system and, beside it, a TEST system holding a copy
# of the same data - so an upgrade, a rates run or a notification campaign can be
# rehearsed against something real. Both can be running at the same moment.
#
# The two differ in four things and nothing else: which configuration file they
# load, which ports they use, what their windows are called, and - the one that
# matters - whether LGERP_ENVIRONMENT is set in that configuration file, which is
# what stops the test system emailing four thousand residents.
#
# So this is ONE script with parameters rather than two scripts that drift apart.
# Start.bat calls it with no arguments and gets exactly what it always got;
# Start-Test.bat calls start-test-windows.ps1, which calls this with the test
# configuration. A defect fixed in the launcher is fixed in both.
# =============================================================================
param(
  # Which configuration file to load. local-config.ps1 is the production one and
  # is the default, so nothing that already calls this script changes behaviour.
  [string]$ConfigFile = 'local-config.ps1',
  [int]$ApiPort = 3000,
  [int]$WebPort = 5173,
  # Printed in the two window titles and in this window. "PROPERTY SYSTEM" for
  # production; the test launcher passes something that says TEST, because these
  # windows sit in a taskbar next to each other all day.
  [string]$Label = 'PROPERTY SYSTEM',
  # Colour of the two child-window banners. Test gets a different one for the
  # same reason the app gets a pink band: two identical windows are two windows
  # somebody will mix up.
  [string]$BannerColour = 'Green'
)
$ErrorActionPreference = 'Stop'

# =============================================================================
# WHY STARTING USED TO TAKE MINUTES, AND WHAT THESE TWO LINES DO ABOUT IT.
#
# The server boots in a second or two. What was taking minutes was this script
# ASKING whether it had, and the reason is Windows PowerShell 5.1 rather than
# anything in the product.
#
#   1. Invoke-WebRequest uses the system's proxy settings by default, including
#      an automatic-configuration (WPAD) lookup, and it does it for
#      http://localhost as readily as for anything else. On a council SOE with a
#      proxy script configured - which is most of them - every single attempt
#      first waits on a WPAD discovery that has nothing to answer it. One call
#      that ought to take a millisecond takes ten to thirty seconds, and the
#      poll below makes sixty of them: the launcher sat there for the better
#      part of twenty minutes reporting that the server was "taking longer than
#      usual", while the server had been up and answering the whole time.
#
#      Nothing this product does is ever a proxy's business. Every address in
#      this script is on this machine. So the proxy is turned off for this
#      process, which is the narrowest possible place to do it: the setting dies
#      with the script and touches nothing the operator has configured.
#
#   2. $ProgressPreference. Invoke-WebRequest draws a progress bar, and in
#      Windows PowerShell 5.1 rendering it into a console costs far more than
#      the request itself. Silencing it is a well-worn several-times speed-up
#      and loses nothing: these requests return a few hundred bytes.
#
# The health poll further down ALSO probes the TCP port first, so the HTTP
# request is only made once something is listening. See it for the rest.
# =============================================================================
try { [System.Net.WebRequest]::DefaultWebProxy = New-Object System.Net.WebProxy } catch { }
$ProgressPreference = 'SilentlyContinue'

# See the note in backup-windows.ps1: under PowerShell 7.4+ a non-zero exit from
# a native command becomes a terminating error, which would make every
# `if ($LASTEXITCODE -ne 0)` below unreachable and replace a sentence written for
# the operator with a stack trace.
if ($PSVersionTable.PSVersion.Major -ge 7) { $PSNativeCommandUseErrorActionPreference = $false }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path -LiteralPath "$root\$ConfigFile")) {
  if ($ConfigFile -eq 'local-config.ps1') {
    Write-Host "It looks like setup hasn't run yet. Please double-click Setup.bat first." -ForegroundColor Red
  } else {
    Write-Host "The test environment has not been set up on this computer yet ($ConfigFile is missing)." -ForegroundColor Red
    Write-Host "Please double-click Setup-Test.bat first." -ForegroundColor Red
  }
  Read-Host "Press Enter to close"; exit 1
}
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

# The environment is read HERE, before the boot-task check, before anything is
# polled and long before a window is opened, because a window that is still
# starting up must already be labelled. Everything below reuses $envName rather
# than reading the configuration file a second time.
#
# Read exactly the way backup-windows.ps1 reads it, and for the reasons set out
# at length there: a person may have typed this line with double quotes, above a
# commented-out example, or with stray spaces inside the quotes. Four scripts
# read this one setting and four spellings of the same regex is how they come to
# disagree about which environment a council is running.
$envName = ''
$cfgLine = Select-String -LiteralPath "$root\$ConfigFile" -Pattern '^\s*\$env:LGERP_ENVIRONMENT\s*=' -ErrorAction SilentlyContinue |
           Select-Object -First 1
if ($cfgLine) {
  $m = [regex]::Match($cfgLine.Line, '=\s*[''"]([^''"]*)[''"]')
  if ($m.Success) { $envName = $m.Groups[1].Value.Trim() }
}
$envTag = Get-EnvironmentTag $envName
Set-WindowTitle (New-WindowTitle $envTag 'START')

# The path is named, not just the fact that something is missing.
#
# This message used to be four words and a dead end. An install at
# C:\Backup [old]\LGERP made the check above answer "missing" about a file that
# was plainly on the disk, because square brackets are wildcards to Test-Path
# unless -LiteralPath is used - so the council re-downloaded LGERP.zip, extracted
# it again, and got exactly the same sentence. Every path check in all sixteen
# scripts now uses -LiteralPath, so this answer is honest again; printing the
# path it looked at is what makes the NEXT one diagnosable in a glance rather
# than by re-doing the download.
if (-not (Test-Path -LiteralPath "$root\apps\web\dist\index.html")) {
  Write-Host "The pre-built website is missing. It should be this file:" -ForegroundColor Red
  Write-Host "  $root\apps\web\dist\index.html" -ForegroundColor Red
  Write-Host "Check whether that file exists. If it does not, use the latest build zip"  -ForegroundColor Red
  Write-Host "(right-click the ZIP itself and choose 'Extract All'), then run Setup.bat." -ForegroundColor Red
  Read-Host "Press Enter to close"; exit 1
}

# =============================================================================
# IS LGERP ALREADY INSTALLED TO START AT BOOT?
# =============================================================================
# Install-Service.bat registers three scheduled tasks that start the API, the
# staff website and the resident app at boot, as SYSTEM. On a machine where that
# has been done, running Start.bat as well is not a second copy of LGERP, it is a
# fight over three ports that the operator always loses:
#
#   * the API window dies immediately, because port 3000 is taken. It now says so
#     plainly (see apps/api/src/main.ts), but the boot-time API goes on answering
#     and the app looks completely normal;
#   * the website cannot even reclaim its port. port-guard.cjs stops a previous
#     server of OUR own, and it does that with taskkill, which an ordinary
#     operator's window is not allowed to use on a process owned by SYSTEM. So it
#     steps aside to 5174 while every bookmark, every shortcut and the front door
#     go on pointing at 5173.
#
# Until now the only thing standing against that was a line in SERVICE.md. This
# is the same advice, said by the thing being double-clicked, at the moment it
# matters.
#
# Only for the production configuration. The test environment runs on its own
# ports (3100 / 5273 / 8181) and does not collide with the boot tasks at all, so
# Start-Test.bat must go on working on a server where they are installed.
if ($ConfigFile -eq 'local-config.ps1') {
  $bootTasks = @()
  foreach ($taskName in @('LGERP API', 'LGERP Web', 'LGERP Resident App')) {
    # Wrapped, and the error stream discarded: schtasks writes to stderr and
    # exits non-zero for a task that is not registered, which is the ordinary
    # answer here and must not be allowed to become a terminating error. A PC
    # with no schtasks at all lands in the same place, which is the right one:
    # nothing is known about boot tasks, so carry on exactly as before.
    try {
      & schtasks.exe /query /tn $taskName 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { $bootTasks += $taskName }
    } catch { }
  }
  if ($bootTasks.Count -gt 0) {
    Write-Host ''
    Write-Host '  LGERP is already installed to start automatically at boot on this PC.' -ForegroundColor Yellow
    Write-Host '  You do not need Start.bat, and running it would only cause a port clash.' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '  Open the system here (the ports the boot-time tasks use):' -ForegroundColor Green
    Write-Host "      Staff       http://localhost:$WebPort" -ForegroundColor Green
    Write-Host '      Residents   http://localhost:8081' -ForegroundColor Green
    Write-Host "      Server      http://localhost:$ApiPort/health" -ForegroundColor Green
    Write-Host ''
    Write-Host '  These were found in Task Scheduler:'
    foreach ($taskName in $bootTasks) { Write-Host "      $taskName" }
    Write-Host ''
    Write-Host '  Starting LGERP again here would not give you a second copy. It would leave'
    Write-Host "  two programs fighting over ports $ApiPort and $WebPort, and the one that loses is this"
    Write-Host '  one: the server window would stop straight away, and the website would move'
    Write-Host "  to port $($WebPort + 1) while everybody's bookmarks still point at $WebPort."
    Write-Host ''
    Write-Host '  IF THE PAGE ABOVE DOES NOT OPEN, the tasks are registered but not running'
    Write-Host '  (a task showing "Ready" in Task Scheduler is registered and stopped). Start'
    Write-Host '  them from an ADMINISTRATOR command prompt, which is the supported way:'
    Write-Host '      schtasks /run /tn "LGERP API"'
    Write-Host '      schtasks /run /tn "LGERP Web"'
    Write-Host '      schtasks /run /tn "LGERP Resident App"'
    Write-Host '  and look in logs\lgerp-api.log if the server still does not answer.'
    Write-Host ''
    Write-Host '  If you would rather go back to starting LGERP by hand with Start.bat,'
    Write-Host '  right-click Uninstall-Service.bat and choose "Run as administrator"'
    Write-Host '  first. See SERVICE.md.'
    Write-Host ''
    Read-Host "Press Enter to close"
    exit 0
  }
}

Write-Host "Starting $Label..." -ForegroundColor Magenta

# =============================================================================
# WHICH BUILD IS ANSWERING BEFORE WE START ANYTHING?
# =============================================================================
# This is the single most valuable line in the script, and it has to happen HERE,
# before a thing is launched, because afterwards the question cannot be answered.
#
# Closing a console window does not reliably stop what it started, so the
# ordinary morning is that yesterday's API is still listening on this port. The
# new server then cannot bind it and stops; the OLD one keeps answering /health;
# and the poll below got its 200, read the build out of it and printed
# "The server is up. Environment: PRODUCTION (build ...)" naming a build that was
# never started. Every "I installed the new version and nothing changed" report
# on this project has been that, and the launcher was the thing saying it was
# fine.
#
# Recording the build that answers BEFORE Start-Process turns that into
# something checkable: if the build after the poll is the same as the build
# before it, nothing new started, whatever the 200 says.
# Is anything LISTENING on the port yet?
#
# A TCP connect that is refused comes back in microseconds, so this is the cheap
# question to ask first and it is the right one: until something is listening
# there is no point building an HTTP request at all. It also means the loop
# below spends its time sleeping rather than inside a web client, which is what
# makes the elapsed-seconds counter it prints honest.
#
# 250ms is generous for a connection to this same machine and short enough that
# a whole poll cycle is still a fraction of a second when nothing is there.
function Test-PortOpen([int] $OnPort) {
  $client = $null
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $async = $client.BeginConnect('127.0.0.1', $OnPort, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(250, $false)) { return $false }
    $client.EndConnect($async)
    return $true
  } catch { return $false } finally { if ($client) { try { $client.Close() } catch { } } }
}

function Get-HealthJson([int] $OnPort) {
  # Nothing listening means nothing to ask. Skipping the HTTP call here is most
  # of the reason this script no longer takes minutes on a machine with a proxy
  # configured; see the note at the top.
  if (-not (Test-PortOpen $OnPort)) { return $null }
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$OnPort/health" -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -eq 200) { return ($r.Content | ConvertFrom-Json) }
  } catch { }
  return $null
}
$priorHealth = Get-HealthJson $ApiPort
$priorBuild = ''
if ($priorHealth -and $priorHealth.build) { $priorBuild = [string]$priorHealth.build }
if ($priorBuild) {
  Write-Host ''
  Write-Host "  Note: something is ALREADY answering on port $ApiPort (build $priorBuild)." -ForegroundColor Yellow
  Write-Host '  That is a server left running from earlier. A new one cannot use that port,' -ForegroundColor Yellow
  Write-Host '  so close every old SERVER window if you want the new build to run.' -ForegroundColor Yellow
}

# Server window: load local settings, then run the API.
#
# PORT is set here as well as (for the test install) in the configuration file,
# because the configuration file is dot-sourced FIRST and this is the launcher's
# own statement of which port it is opening the browser at. If they ever
# disagreed, the browser would open a window pointed at a server that is not
# there - so the launcher wins, and it wins visibly.
# $root is doubled-up for single quotes before it goes into the command string.
# The two child windows are started with -Command and a string, and the path is
# inside single quotes in that string - so an install folder containing an
# apostrophe (C:\Users\O'Brien\LGERP, which is an ordinary Windows username here)
# closed the quote early, left the rest of the line unterminated, and BOTH
# windows died instantly with a parse error. Doubling an apostrophe is how a
# single-quoted PowerShell string carries one.
$rootQ = $root.Replace("'", "''")
# THE TITLE IS THE FIRST STATEMENT IN THE CHILD WINDOW, before the configuration
# file is dot-sourced and long before node starts, so the window is labelled
# while it is still starting up rather than only once it works. It is set on the
# CHILD rather than here because the child is the window that stays open all day;
# this launcher window closes.
$apiTitle = New-WindowTitle $envTag 'SERVER'
$webTitle = New-WindowTitle $envTag 'WEBSITE'
$apiCmd = "try { `$Host.UI.RawUI.WindowTitle = '$apiTitle' } catch { }; " +
          ". '$rootQ\$ConfigFile'; `$env:PORT = '$ApiPort'; Set-Location -LiteralPath '$rootQ\apps\api'; " +
          "Write-Host '$Label - SERVER (leave this window open)' -ForegroundColor $BannerColour; node dist/main.js"
Start-Process powershell -ArgumentList "-NoExit","-NoProfile","-Command",$apiCmd

# Website window: serve the pre-built website with the built-in Node server.
#
# LGERP_API_PORT is what the page uses to find its own API. Without it the staff
# app assumes 3000 - which on a machine running both environments is the
# PRODUCTION API, so the test website would quietly show, and edit, live data.
# That is the single worst thing this launcher could get wrong, so it is passed
# explicitly on both sides rather than defaulted on either.
#
# The environment was read out of the configuration file at the TOP of this
# script, in this process, and is passed to the website window as a plain value.
# Two reasons it is not done by dot-sourcing the config in that window: the
# website is a static file server and has no business holding DATABASE_URL (the
# same rule start-resident-app-windows.ps1 states at length), and a value read
# there can be printed in this window, which is where somebody looks when they
# are not sure which of the two systems they just started.
$envAssign = if ($envName) { "`$env:LGERP_ENVIRONMENT = '$envName'; " } else { '' }

# -----------------------------------------------------------------------------
# THROW AWAY YESTERDAY'S ANSWER BEFORE ASKING TODAY'S QUESTION.
#
# serve.cjs writes the port it actually got to .runtime-port and deletes the file
# when it exits. That deletion is an exit handler, and an exit handler does not
# run when the process is HARD KILLED - which is exactly how the previous server
# usually goes, because port-guard.cjs stops it with `taskkill /PID /T /F`. So
# the file routinely survives its writer.
#
# What that costs: the loop below polls every 500 ms and accepts the first number
# it sees, and a freshly started serve.cjs takes longer than that to write its
# own. So the launcher reads a stale file, and the worst case is not cosmetic -
# the stale file says 5173, LGERP actually lands on 5174, and the browser opens
# on whatever OTHER program is on 5173. start-secure-windows.ps1 reads the same
# file to decide where to point the council's certified hostname, which turns the
# same stale number into a TLS front door proxying a council's own name to
# somebody else's server.
#
# Deleting it first makes the file mean what it says: it is there because the
# server we just started wrote it, or it is not there and we fall back to the
# port we asked for.
$portFile = "$root\apps\web\.runtime-port"
Remove-Item -LiteralPath $portFile -Force -ErrorAction SilentlyContinue

$webCmd = "try { `$Host.UI.RawUI.WindowTitle = '$webTitle' } catch { }; " +
          "Set-Location -LiteralPath '$rootQ\apps\web'; `$env:PORT = '$WebPort'; `$env:LGERP_API_PORT = '$ApiPort'; $envAssign" +
          "Write-Host '$Label - WEBSITE (leave this window open)' -ForegroundColor $BannerColour; node serve.cjs"
Start-Process powershell -ArgumentList "-NoExit","-NoProfile","-Command",$webCmd

Write-Host "`nTwo windows are opening (server + website)."

# Which port did the website actually get? Usually the one asked for, but if
# another program already had it the server steps aside onto the next free one
# and writes the real answer to .runtime-port. Opening a hardcoded port in that
# case would show the OTHER program's page, which looks exactly like LGERP being
# broken.
$port = $WebPort
for ($i = 0; $i -lt 24; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path -LiteralPath $portFile) {
    $read = (Get-Content -LiteralPath $portFile -Raw).Trim()
    if ($read -match '^\d+$') { $port = [int]$read; break }
  }
}

# Wait for the SERVER as well, not just the website.
#
# The website serves pre-built files, so it answers almost immediately; the API
# has to boot and connect to the database, which takes several seconds longer.
# Opening the browser as soon as the website was up put the sign-in page in front
# of the user while the API was still starting - so the first two or three
# attempts failed with a connection error that read like a broken app. Waiting
# here costs a few seconds once and removes the problem entirely.
Write-Host "`nWaiting for the server to finish starting..."
$apiReady = $false
$healthBody = $null
# Measured, not counted. The loop used to report "taking longer than usual" on
# its thirtieth pass and call that thirty seconds, which was true only if each
# pass took a second - and when this was slow, each pass was taking twenty. So
# the operator was told a number that was wrong by a factor of twenty about the
# one thing they were waiting on. A clock cannot drift like that.
$waitStart = Get-Date
$said10 = $false; $said30 = $false
while (((Get-Date) - $waitStart).TotalSeconds -lt 90) {
  if (Test-PortOpen $ApiPort) {
    try {
      $r = Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/health" -UseBasicParsing -TimeoutSec 3
      if ($r.StatusCode -eq 200) { $apiReady = $true; $healthBody = $r.Content; break }
    } catch { }
  }
  Start-Sleep -Milliseconds 400
  $waited = [int]((Get-Date) - $waitStart).TotalSeconds
  if (-not $said10 -and $waited -ge 10) { $said10 = $true; Write-Host "  still starting after $waited seconds (normal on the first run after Setup)..." }
  if (-not $said30 -and $waited -ge 30) {
    $said30 = $true
    Write-Host "  $waited seconds and still waiting. Look at the SERVER window - the reason is printed there." -ForegroundColor Yellow
    Write-Host '  The usual two: the database service is not running, or an old server still holds the port.' -ForegroundColor Yellow
  }
}
if ($apiReady) {
  # Said out loud, because "how long did it take" was until now something nobody
  # could answer, and it is the first question asked when it is slow again.
  $took = [math]::Round(((Get-Date) - $waitStart).TotalSeconds, 1)
  Write-Host "  The server answered after $took seconds."
}
if ($apiReady) {
  $h = $null
  try { $h = $healthBody | ConvertFrom-Json } catch { }

  # ---------------------------------------------------------------------------
  # IS THIS THE SERVER WE JUST STARTED, OR THE ONE THAT WAS ALREADY THERE?
  # ---------------------------------------------------------------------------
  # A 200 from /health proves that A server is answering. It does not prove that
  # OUR server is answering, and on this product the difference has cost more
  # support time than anything else. The build recorded before Start-Process is
  # what settles it: a port cannot be handed from the old process to the new one
  # without the old one letting go, so a build that has not changed is a build
  # that never restarted.
  #
  # It is said as plainly as it can be said, and success is NOT reported, because
  # a green line here is the thing that sent people away to look somewhere else.
  $newBuild = ''
  if ($h -and $h.build) { $newBuild = [string]$h.build }
  if ($priorBuild -and $newBuild -and $newBuild -eq $priorBuild) {
    Write-Host ''
    Write-Host '  ================================================================' -ForegroundColor Red
    Write-Host '   THIS IS THE SERVER THAT WAS ALREADY RUNNING. NOTHING NEW STARTED.' -ForegroundColor Red
    Write-Host '  ================================================================' -ForegroundColor Red
    Write-Host ''
    Write-Host "   Port $ApiPort was already taken when Start.bat ran, and it is still the" -ForegroundColor Red
    Write-Host "   same server answering on it: build $priorBuild, exactly as before." -ForegroundColor Red
    Write-Host '   The SERVER window that just opened will have stopped with a message' -ForegroundColor Red
    Write-Host '   saying the port is in use.' -ForegroundColor Red
    Write-Host ''
    Write-Host '   If you have just installed a new build, YOU ARE NOT LOOKING AT IT.' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '   To fix it: close EVERY window titled SERVER, including any left over'
    Write-Host '   from earlier, then run Start.bat again. If closing the windows is not'
    Write-Host '   enough, sign out of Windows or restart the PC, which always is.'
    Write-Host ''
  } else {
    # ======================================================================
    # "UP" USED TO MEAN "/health ANSWERED", AND /health IS DELIBERATELY
    # DEPENDENCY-FREE.
    #
    # /health is liveness: it says the Node process is running and says nothing
    # about anything else, on purpose. /ready is the one that asks the database.
    # No script in this product called it. So with PostgreSQL stopped, this
    # window printed a green "The server is up.", opened the browser, and the
    # operator met the failure at the sign-in box instead - where, until this
    # build, it read "Something went wrong. Please try again."
    #
    # A launcher that reports success while the thing it launched cannot do its
    # job is worse than one that reports nothing.
    # ======================================================================
    $ready = $null
    try {
      $rr = Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/ready" -UseBasicParsing -TimeoutSec 5
      $ready = $rr.Content | ConvertFrom-Json
    } catch {
      # A 503 comes back as an exception in PowerShell 5.1; read the body it carries.
      try { $ready = (New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() | ConvertFrom-Json } catch { }
    }
    if ($ready -and $ready.status -ne 'ok') {
      Write-Host ''
      Write-Host '  THE SERVER STARTED BUT CANNOT REACH ITS DATABASE.' -ForegroundColor Red
      Write-Host ''
      Write-Host '   LGERP is running, and every screen will refuse to load until the'
      Write-Host '   database is available.'
      Write-Host ''
      if ($ready.councils) {
        foreach ($c in $ready.councils) {
          if (-not $c.ok) { Write-Host ("   Council {0}: {1}" -f $c.council, ($(if ($c.error) { $c.error } else { 'could not be reached' }))) -ForegroundColor Yellow }
        }
        Write-Host ''
      }
      Write-Host '   To fix it: press the Windows key, type Services, and check that'
      Write-Host '   postgresql-x64-16 is Running. Start it if it is not, then run'
      Write-Host '   Start.bat again. Check-Database.bat will also tell you.'
      Write-Host ''
    } else {
      Write-Host "  The server is up, and it can reach its database." -ForegroundColor Green
    }
    # SAY WHICH ENVIRONMENT ANSWERED. /health reports it beside the build stamp,
    # and with two systems on one machine the most expensive mistake available is
    # doing the right thing in the wrong one. This is the cheapest possible place
    # to catch a launcher pointed at the wrong configuration file.
    if ($h -and $h.environment) {
      if ($h.isProduction) {
        Write-Host "  Environment: PRODUCTION (build $($h.build))" -ForegroundColor Green
      } else {
        Write-Host "  Environment: $($h.environmentLabel.ToUpper()) (build $($h.build))" -ForegroundColor Yellow
        Write-Host "  Nothing sent from this system will reach a real person." -ForegroundColor Yellow
      }
    }
  }

  # ---------------------------------------------------------------------------
  # THE TITLE WAS A GUESS. THE SERVER IS THE AUTHORITY.
  # ---------------------------------------------------------------------------
  # Be honest about what a window title can know. It was written from the
  # CONFIGURATION FILE, minutes before the API had booted, because a window that
  # is still starting up has to be labelled too. The API knows more: it resolves
  # the same setting in its own process AND compares it with the stamp inside the
  # database it actually connected to, so a server pointed at a database
  # belonging to a different environment is something only /health can see.
  #
  # When the two disagree the titles are wrong, and a label that is wrong and
  # silent is worse than no label at all - it is the thing staff would have
  # trusted. So it is said out loud, in the same style as the stale-server
  # refusal above, and this window is retitled to what the server says.
  #
  # The SERVER and WEBSITE windows cannot be retitled from here: their titles
  # live in their own processes and there is no supported way to reach into
  # another console's title. That limit is stated rather than papered over.
  if ($h -and $h.environment) {
    $healthTag = Get-EnvironmentTag ([string]$h.environment)
    # Lean the same way environment.ts leans. If the server says this is NOT
    # production, no arrangement of names may produce a production title.
    if ((-not $h.isProduction) -and $healthTag -eq 'PRODUCTION') { $healthTag = 'NOT LIVE' }
    if ($healthTag -ne $envTag) {
      Write-Host ''
      Write-Host '  ----------------------------------------------------------------' -ForegroundColor Red
      Write-Host '   THE WINDOW TITLES AND THE SERVER DISAGREE ABOUT THIS SYSTEM.' -ForegroundColor Red
      Write-Host '  ----------------------------------------------------------------' -ForegroundColor Red
      Write-Host "   The window titles say $envTag. That was read from $ConfigFile before" -ForegroundColor Red
      Write-Host '   the server had started, which is all a title can ever know.' -ForegroundColor Red
      Write-Host "   The server itself reports $healthTag (build $($h.build))." -ForegroundColor Red
      Write-Host ''
      Write-Host '   BELIEVE THE SERVER, NOT THE TITLES. It is the only one of the two that' -ForegroundColor Yellow
      Write-Host '   has seen the database, and it is what decides whether anything is' -ForegroundColor Yellow
      Write-Host '   allowed to reach a real person.' -ForegroundColor Yellow
      Write-Host ''
      Write-Host '   This window has been retitled to what the server says. The SERVER and'
      Write-Host '   WEBSITE windows cannot be retitled from here, so they still carry the'
      Write-Host "   $envTag label and it is the wrong one. Close all three windows, correct"
      Write-Host "   $ConfigFile, and start again."
      Write-Host ''
      Set-WindowTitle (New-WindowTitle $healthTag 'START')
    }
  }

  # ---------------------------------------------------------------------------
  # IS THIS INSTALL FOLDER STILL THE ONE THAT SHIPPED?
  # ---------------------------------------------------------------------------
  # /health has carried packageCheck for some time and no launcher has ever shown
  # it. It is the one field that names a HALF-UPGRADED install: a new zip
  # extracted over an old folder (which leaves every deleted file behind and
  # every unchanged-name file in whichever state won), or a .ps1 patched in place
  # on the council's PC. Both produce a system whose build stamp is entirely
  # convincing and whose behaviour belongs to no release anybody can reproduce.
  #
  # The first call to /health starts the re-hash in the background and answers
  # 'checking', so the honest answer usually arrives a second or two later. Ask
  # again rather than reporting a verdict that has not been reached.
  if ($h -and $h.packageCheck -eq 'checking') {
    for ($i = 0; $i -lt 10; $i++) {
      Start-Sleep -Seconds 1
      $again = Get-HealthJson $ApiPort
      if ($again) { $h = $again }
      if (-not $h -or $h.packageCheck -ne 'checking') { break }
    }
  }
  if ($h -and $h.packageCheck -eq 'differs') {
    $changedCount = if ($h.packageChangedCount) { [string]$h.packageChangedCount } else { 'Some' }
    Write-Host ''
    Write-Host '  ----------------------------------------------------------------' -ForegroundColor Yellow
    Write-Host '   WARNING: THIS INSTALL FOLDER IS NOT THE ONE THAT WAS DELIVERED.' -ForegroundColor Yellow
    Write-Host '  ----------------------------------------------------------------' -ForegroundColor Yellow
    Write-Host "   $changedCount file(s) do not match what the package recorded when it was built." -ForegroundColor Yellow
    if ($h.packageChanged) {
      Write-Host '   The first few are:' -ForegroundColor Yellow
      foreach ($f in $h.packageChanged) { Write-Host "      $f" -ForegroundColor Yellow }
    }
    Write-Host ''
    Write-Host '   This is almost always a new zip extracted ON TOP OF an old folder.'
    Write-Host '   That leaves a mixture of two builds: files no longer in the new release'
    Write-Host '   stay behind, and what you are running matches no release at all.'
    Write-Host ''
    Write-Host '   What to do: extract the zip again into a NEW, EMPTY folder, copy your'
    Write-Host '   own local-config.ps1, local-network.ps1, local-brand.ps1 and brand.json'
    Write-Host '   files across, and start it from there. UPDATE-AND-VERIFY.txt has the'
    Write-Host '   full list and the right order.'
    Write-Host ''
  }
} else {
  Write-Host "  The server has not answered yet. Opening the app anyway - if sign in does not work," -ForegroundColor Yellow
  Write-Host "  look at the SERVER window for the reason, then refresh the page." -ForegroundColor Yellow
}

$url = "http://localhost:$port"
Start-Process $url
Write-Host "`nIf the page is blank, wait a few more seconds and refresh."
Write-Host "The app is at  $url" -ForegroundColor Green
Read-Host "Press Enter to close this window (the two app windows stay open)"
