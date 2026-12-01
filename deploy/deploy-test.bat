@echo off
rem Deploys the LGERP build in this repository to the TEST copy on the server.
rem Live is not touched. The test copy must be set up once first: see README.txt,
rem "Test environment on the server".
rem   deploy-test.bat -Check       show what would be deployed, change nothing
rem   deploy-test.bat              deploy to test (asks you to confirm)
rem   deploy-test.bat -Rollback    undo the last test release
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Deploy-LGERP.ps1" -Test %*
exit /b %ERRORLEVEL%
