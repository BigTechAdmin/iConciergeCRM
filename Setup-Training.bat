@echo off
REM Double-click me to build the TRAINING environment beside the real one.
REM
REM It creates a SEPARATE database (LGERP_TRAINING by default), writes its own
REM settings file (local-config-training.ps1) and its own ports, and marks the whole
REM install as a test environment - which is what stops it emailing, texting or
REM sending alerts to real residents.
REM
REM Run Setup.bat first for the real system. Then run this. Then, to fill the
REM test environment with a copy of the real data, run Refresh-Training.bat.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0setup-windows.ps1" -Training %*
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
