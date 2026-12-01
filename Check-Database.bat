@echo off
REM Double-click me to check that the system is saving to your database.
REM (Read-only - it never changes anything.)
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0check-database.ps1"
REM Hand the script's own result back. There is no `pause` in this launcher - the
REM PowerShell script waits for Enter itself - but without this line a caller
REM would be told 0 even when the check reported a problem.
exit /b %ERRORLEVEL%
