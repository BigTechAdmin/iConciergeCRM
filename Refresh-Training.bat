@echo off
REM Double-click me to refill the TRAINING environment with a copy of the real data.
REM
REM It backs production up (the same backup Backup.bat takes), restores that copy
REM into the TRAINING database, marks the copy as the training environment, and asks what
REM should happen to residents' email addresses and mobile numbers.
REM
REM IT ONLY EVER RUNS ONE WAY: production -> test. It reads both databases first
REM and refuses outright if the target is production, or if the two configuration
REM files point at the same database. Nothing here can overwrite the live system.
REM
REM Close the TRAINING server window first (Start-Training.bat's windows), or the restore
REM will fail because something is still connected to the database.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0refresh-test-windows.ps1" -Target Training %*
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
REM exit code is `pause`'s, which is always 0 - so a scheduled weekly refresh
REM would report success every time, including the runs that refused to run.
exit /b %LGERP_RC%
