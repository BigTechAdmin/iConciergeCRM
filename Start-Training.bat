@echo off
REM Double-click me to start the TRAINING environment (after running Setup-Training.bat once).
REM
REM This is the COPY, not the real system. It holds a copy of the council's data
REM so an upgrade, a rates run or a notification campaign can be rehearsed
REM against something real - and it will NOT send anything to anybody: no email,
REM no text messages, no push alerts and no card payments. A pink band across the
REM top of every screen says so and cannot be closed.
REM
REM It uses its own ports (API 3200, website 5373), so it can be open at the same
REM time as the real system. Start.bat is still the real system.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0start-training-windows.ps1"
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
