@echo off
REM =============================================================================
REM  Double-click me first (one time) to set up the system against your PostgreSQL.
REM
REM  Nothing is downloaded to install LGERP or to run it: the server, the website
REM  and every runtime dependency ship inside this package already built, so Setup
REM  works with no internet connection at all, and so does using the system
REM  afterwards.
REM
REM  One exception, worth knowing before go-live: the MAP BACKDROP. Screens that
REM  draw a map fetch the mapping library and the map tiles from the internet.
REM  Without a connection those screens still work and still show your own data;
REM  after about twenty seconds the map area says plainly that the backdrop could
REM  not be loaded, rather than sitting blank. Nothing else needs the internet.
REM
REM  Setup will ask whether this is an evaluation (loads sample data) or a real
REM  council install (reference data only, empty registers). To skip the question,
REM  run from a command prompt as:
REM      Setup.bat -Clean     real council use
REM      Setup.bat -Demo      evaluation / demonstration
REM
REM  This window is kept open at the end so you can always read any messages,
REM  even if setup stops early.
REM =============================================================================
REM %* passes any -Clean / -Demo switch straight through to the PowerShell script.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0setup-windows.ps1" %*
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   Setup has finished (or stopped above). Read any messages,
echo   then press a key to close this window.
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
