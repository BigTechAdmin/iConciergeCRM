@echo off
REM =============================================================================
REM  Stop LGERP starting at boot (undo Install-Service.bat).
REM  All three go: LGERP API, LGERP Web and LGERP Resident App.
REM  RIGHT-CLICK this file and choose "Run as administrator".
REM
REM  These are SCHEDULED TASKS, not Windows services - see SERVICE.md for why.
REM  This also removes the three real Windows services that builds before
REM  ai-nlu-2026-08-27e registered, so a council upgrading from one of those does
REM  not end up with an old service and a new task fighting over ports 3000,
REM  5173 and 8081. Both are removed with tooling built into Windows
REM  (schtasks.exe and sc.exe); nothing is downloaded and nothing is vendored.
REM
REM  Run this from the folder the tasks were installed FROM. A scheduled task
REM  records the full path of the script it runs, so removing it from a different
REM  copy of LGERP is fine for the task itself but leaves you guessing about
REM  which folder is live. Upgrade.bat does this in the right order.
REM
REM  "LGERP Resident App was not registered" is normal on a PC set up from a
REM  build before the resident app started at boot. Nothing is wrong.
REM =============================================================================
setlocal
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   This needs to run as Administrator.
  echo   Close this window, then RIGHT-CLICK Uninstall-Service.bat and choose
  echo   "Run as administrator".
  echo.
  if not "%LGERP_NONINTERACTIVE%"=="1" pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 ( echo Node.js was not found. Install it from https://nodejs.org then try again. & if not "%LGERP_NONINTERACTIVE%"=="1" pause & exit /b 1 )

node "%~dp0service\uninstall-service.js"
set RC=%ERRORLEVEL%

echo.
if not "%RC%"=="0" (
  echo   Something above could not be removed. Read the message and run this
  echo   again as administrator.
) else (
  echo   LGERP no longer starts at boot. You can go back to using Start.bat and
  echo   Start-Resident-App.bat, or run Install-Service.bat again to re-enable it.
)
echo.
REM Pause only when somebody is watching. A scheduled task set to run whether
REM the user is logged on or not has NO console: an unguarded `pause` blocks on a
REM keypress that can never arrive, the task sits at Running for ever, the next
REM night's run is suppressed, and Task Scheduler never reports a failure. Set
REM LGERP_NONINTERACTIVE=1 in the task (or call the .ps1 directly) to skip it.
if not "%LGERP_NONINTERACTIVE%"=="1" pause
exit /b %RC%
