@echo off
rem Deploys the LGERP build in this repository to the LIVE server.
rem   deploy-live.bat -Check       show what would be deployed, change nothing
rem   deploy-live.bat              deploy (asks you to confirm)
rem   deploy-live.bat -Rollback    undo the last release
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Deploy-LGERP.ps1" %*
exit /b %ERRORLEVEL%
