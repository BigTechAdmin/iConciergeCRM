@echo off
REM ============================================================================
REM  Double-click me to let OTHER computers and phones use LGERP safely.
REM
REM  It sets up secure (https) access: it finds or creates a certificate, asks
REM  what address people will type, and writes the settings down.
REM
REM  RUN THIS AGAIN whenever your certificate is renewed. Nothing else needs to
REM  change when a certificate is replaced.
REM
REM  You do NOT need this if LGERP is only ever used on this one computer.
REM
REM  IMPORTANT: right-click and choose "Run as administrator". Creating a
REM  certificate, opening port 443 and setting firewall rules all need it.
REM ============================================================================
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0configure-network.ps1"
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
