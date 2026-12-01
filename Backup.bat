@echo off
REM Double-click me to back up the LGERP database to a file in .\backups
REM Keeps the last 14. Copy that folder somewhere off this computer.
REM
REM If attachments have been moved OUT of the database (ATTACHMENT_STORAGE),
REM the dump on its own is not the whole backup. This copies the attachment
REM folder too when it can reach it, and FAILS WITH EXIT CODE 2 when it cannot -
REM so a scheduled task cannot report success every night while backing up half
REM the data. Add -AcceptIncomplete once the store is backed up another way.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0backup-windows.ps1" %*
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
REM exit code is `pause`'s, which is always 0 - so Task Scheduler would report
REM every backup as successful, including the ones that were not.
exit /b %LGERP_RC%
