@echo off
REM Double-click me to start the system (after running Setup.bat once).
REM This window is kept open at the end so you can always read any messages,
REM even if it stops early.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0start-windows.ps1"
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   If the app did not open, read any messages above,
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
