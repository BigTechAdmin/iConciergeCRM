@echo off
REM Double-click me to prove the newest backup can be restored.
REM It restores the newest production backup into a scratch database, checks it
REM against the live one, drops the scratch copy and records the result, which
REM System Health then shows. Run it at least every quarter.
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0restore-test-windows.ps1" %*
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   Read any messages above, then press a key to close.
echo ------------------------------------------------------------
REM Pause only when somebody is watching (see Restore.bat). A scheduled task
REM sets LGERP_NONINTERACTIVE=1 so the window closes by itself.
if not "%LGERP_NONINTERACTIVE%"=="1" pause
exit /b %LGERP_RC%
