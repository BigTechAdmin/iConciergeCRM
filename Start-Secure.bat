@echo off
REM ============================================================================
REM  Double-click me to start LGERP with SECURE (https) access.
REM
REM  Use this instead of Start.bat once other computers and phones use the
REM  system. It starts the same server and both apps, but keeps them on this
REM  computer and puts a secure front door in front of them, so nothing crosses
REM  your network unencrypted.
REM
REM  Before the first time:
REM     1. Setup.bat                (once - the database)
REM     2. Configure-Network.bat    (once - the address and the certificate)
REM
REM  IMPORTANT: right-click and choose "Run as administrator". Port 443 cannot
REM  be opened without it.
REM
REM  Four windows will open. Leave all four open. To stop LGERP, close them.
REM ============================================================================
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0start-secure-windows.ps1"
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   If the site did not open, read any messages above,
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
