@echo off
REM =============================================================================
REM  Start LGERP automatically at boot - the staff API, the staff website and the
REM  resident app - so you do not have to double-click Start.bat and
REM  Start-Resident-App.bat and leave the windows open.
REM
REM  WHAT THIS CREATES: three SCHEDULED TASKS, not Windows services.
REM
REM      LGERP API            port 3000
REM      LGERP Web            port 5173
REM      LGERP Resident App   port 8081
REM
REM  They run at system startup as SYSTEM, they survive a reboot, and you will
REM  find them in TASK SCHEDULER - not in services.msc. That distinction is real
REM  and this script says it out loud rather than calling them services.
REM
REM  WHY NOT REAL SERVICES. node.exe is not a Windows service binary: point
REM  sc.exe at it and the Service Control Manager kills it after 30 seconds with
REM  "Error 1053". Making a real service out of it needs a wrapper executable,
REM  and LGERP deliberately ships NO executables - no .exe, no .dll - because an
REM  earlier build shipped a service wrapper and a privilege-elevation tool
REM  inside an npm package, and Windows Defender classified the download as
REM  Trojan:Win32/MalUri.A!cl (Severe) and deleted a customer's copy of
REM  LGERP.zip. A scheduled task gives you everything that mattered here with
REM  nothing vendored. If your monitoring needs real service entries, install
REM  NSSM yourself and point it at  node service\run-service.js api . See
REM  SERVICE.md.
REM
REM  THE RESIDENT APP IS INCLUDED. It used to be the one half of the product that
REM  did not start on its own, so it was a console window somebody had to
REM  remember to reopen after every reboot - and when they forgot, residents lost
REM  the app while nothing on the staff side looked wrong.
REM
REM  The resident app gets its branding from apps\mobile\brand.json and, if you
REM  have one, local-brand.ps1. It is deliberately NOT given local-config.ps1:
REM  that file holds the database password, and a server that answers the public
REM  has no business holding it. See service\run-service.js.
REM
REM  RIGHT-CLICK this file and choose "Run as administrator".
REM  Run Setup.bat once first, if you haven't already.
REM
REM  NOTHING IS DOWNLOADED and nothing is installed - not here, and not anywhere
REM  else in installing or running LGERP. This used to fetch a helper package
REM  from the npm registry into service\; there is no helper package any more, so
REM  this works with the network cable out and always did need to.
REM
REM  The wording above is deliberate. db\releasecheck.js scans this whole file for
REM  the literal package-manager install commands, comments included, because the
REM  only honest way to assert "this downloads nothing" is a text scan that cannot
REM  be argued with. Do not reintroduce those words here, even to explain them.
REM
REM  The one part of the product that does reach the internet is the MAP BACKDROP:
REM  screens that draw a map fetch the mapping library and the map tiles from the
REM  web. Those screens still work without it and still show the council's own
REM  data - the map area says the backdrop could not be loaded rather than
REM  sitting blank. Nothing else needs a connection.
REM =============================================================================
setlocal
cd /d "%~dp0"

REM --- must be Administrator ---
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   This needs to run as Administrator.
  echo   Close this window, then RIGHT-CLICK Install-Service.bat and choose
  echo   "Run as administrator".
  echo.
  if not "%LGERP_NONINTERACTIVE%"=="1" pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 ( echo Node.js was not found. Install it from https://nodejs.org then try again. & if not "%LGERP_NONINTERACTIVE%"=="1" pause & exit /b 1 )

REM schtasks.exe is part of Windows and has been since XP. If it is genuinely
REM missing, something has removed it from this SOE, and saying so here is much
REM clearer than a "not recognised as an internal or external command" three
REM screens further down.
where schtasks >nul 2>&1
if errorlevel 1 (
  echo.
  echo   schtasks.exe was not found on this PC. It is part of Windows, so this
  echo   normally means a hardened SOE has removed or blocked it.
  echo   Use Start.bat and Start-Resident-App.bat instead, or ask your IT team
  echo   to start LGERP at boot by whatever means they do allow. See SERVICE.md.
  echo.
  if not "%LGERP_NONINTERACTIVE%"=="1" pause
  exit /b 1
)

if not exist "local-config.ps1" (
  echo.
  echo   Please run Setup.bat once first ^(it saves your database settings^),
  echo   then run this again.
  echo.
  if not "%LGERP_NONINTERACTIVE%"=="1" pause
  exit /b 1
)

node "%~dp0service\install-service.js"
set RC=%ERRORLEVEL%

echo.
echo ------------------------------------------------------------
if not "%RC%"=="0" (
  echo   Something above did not work. Read the message, fix it, and
  echo   run this again as administrator. Nothing else was changed.
) else (
  echo   Done. Staff open    http://localhost:5173
  echo         Residents open http://localhost:8081
  echo   ^(or this PC's address on those ports, from the council network^).
  echo   All three start automatically on boot - you do NOT need to run
  echo   Start.bat or Start-Resident-App.bat anymore.
  echo.
  echo   These are SCHEDULED TASKS. Look for them in Task Scheduler,
  echo   not in the Services app. To remove them: Uninstall-Service.bat.
)
echo ------------------------------------------------------------
REM Pause only when somebody is watching. A scheduled task set to run whether
REM the user is logged on or not has NO console: an unguarded `pause` blocks on a
REM keypress that can never arrive, the task sits at Running for ever, the next
REM night's run is suppressed, and Task Scheduler never reports a failure. Set
REM LGERP_NONINTERACTIVE=1 in the task (or call the .ps1 directly) to skip it.
if not "%LGERP_NONINTERACTIVE%"=="1" pause
exit /b %RC%
