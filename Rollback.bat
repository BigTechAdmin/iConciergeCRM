@echo off
REM =============================================================================
REM  ROLL BACK an upgrade - put the previous build and its database back.
REM
REM  Double-click this from the NEW folder (the one you upgraded into). It reads
REM  upgrade-state.json, which Upgrade.bat wrote before it changed anything.
REM
REM  A rollback is TWO things, because migrations here are forward-only and
REM  cannot be un-applied:
REM    1. restore the database from the backup Upgrade.bat took, and
REM    2. go back to the old folder's code.
REM  Doing only one of them leaves a build and a schema that do not match.
REM
REM  YOU WILL LOSE everything recorded since that backup - requests lodged,
REM  bookings made, payments receipted. If the new build has been live for a
REM  working day, weigh that against fixing forward before you run this.
REM
REM  Run AS ADMINISTRATOR if the system runs as Windows services.
REM =============================================================================
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0rollback-windows.ps1" %*
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   Read the messages above before closing this window.
echo ------------------------------------------------------------
REM Pause only when somebody is watching. A scheduled task set to run whether
REM the user is logged on or not has NO console: an unguarded `pause` blocks on a
REM keypress that can never arrive, the task sits at Running for ever, the next
REM night's run is suppressed, and Task Scheduler never reports a failure. Set
REM LGERP_NONINTERACTIVE=1 in the task (or call the .ps1 directly) to skip it.
if not "%LGERP_NONINTERACTIVE%"=="1" pause
REM Hand the script's own result back to whoever started us. Without this the
REM exit code is `pause`'s, which is always 0 - so a refusal, a failed check or a
REM script that stopped early would be reported to the caller as success.
exit /b %LGERP_RC%
