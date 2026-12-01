@echo off
REM Double-click me to open the TRAINING resident app on this computer (port 8281).
REM
REM It talks to the TEST API on port 3100, not the real one. A pink band across
REM the top says "This is the Test version of the council app" and cannot be
REM closed - a resident or a staff member given this address must know that
REM nothing they do here reaches the council.
REM
REM Start the test system first (Start-Test.bat) so its API is running.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0start-resident-app-training-windows.ps1"
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   Read any messages above, then press a key to close.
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
