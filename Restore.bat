@echo off
REM Double-click me to restore the LGERP database from a backup file.
REM It lists what is in .\backups and asks which one.
REM Restoring over the live database asks twice before doing anything.
REM
REM If this database expects attachment files stored OUTSIDE it, the restore is
REM only half done until those files are back too. This offers to put them back
REM from the `attachments` folder beside the dump, and exits with code 2 if they
REM are still outstanding - because "the database is restored" is not the same
REM sentence as "the council has its documents".
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0restore-windows.ps1" %*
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
exit /b %LGERP_RC%
