@echo off
REM =============================================================================
REM  UPGRADE an existing LGERP install to this build.
REM
REM  Extract the new LGERP.zip into a FRESH, EMPTY folder, then double-click THIS
REM  file from that new folder. It will ask where the old install is.
REM
REM  What it does, in order:
REM    1. checks this package is complete
REM    2. checks the encryption keyring is outside the install folder (so this
REM       upgrade cannot destroy it) and stops if somebody has moved it inside
REM    3. copies your settings and branding across from the old folder
REM    4. stops the old system
REM    5. TAKES A DATABASE BACKUP - and stops, changing nothing, if it cannot
REM    6. applies the new build's migrations and reference data
REM    7. starts the new build and PROVES it is the one running
REM
REM  Migrations in this product are forward-only: there is no way to un-apply
REM  one. That is why the backup in step 5 is not optional - it is the rollback.
REM  If anything goes wrong, run Rollback.bat.
REM
REM  Run this AS ADMINISTRATOR if your system runs as Windows services
REM  (right-click, "Run as administrator"), because it has to remove and
REM  re-register them.
REM
REM  ONE THING TO EXPECT AFTERWARDS, SO IT DOES NOT LOOK LIKE A BROKEN UPGRADE.
REM  If this install still signs in as gloria with the password lgerp, the next
REM  sign-in will ask for a new password and will not let that account do
REM  anything else until it has one. That password is printed in this product's
REM  own documentation, so it is public knowledge, and this build stops treating
REM  it as a password. Choose a new one and carry on: no data is touched, and an
REM  install whose password was changed at some point sees nothing different.
REM
REM  Read UPDATE-AND-VERIFY.txt first if you have not upgraded before.
REM =============================================================================
powershell -ExecutionPolicy Bypass -NoProfile -File "%~dp0upgrade-windows.ps1" %*
set LGERP_RC=%ERRORLEVEL%
echo.
echo ------------------------------------------------------------
echo   Read the messages above before closing this window.
echo.
echo   If the first sign-in asks for a new password, that is this
echo   build and not a fault: the published password lgerp can no
echo   longer be used to run the system. Choose a new one, write it
echo   down safely, and carry on. Nothing else has changed.
echo.
echo   To re-check afterwards:  Upgrade.bat -VerifyOnly
echo   To go back:              Rollback.bat
echo ------------------------------------------------------------
REM Pause only when somebody is watching. A scheduled task set to run whether
REM the user is logged on or not has NO console: an unguarded `pause` blocks on a
REM keypress that can never arrive, the task sits at Running for ever, the next
REM night's run is suppressed, and Task Scheduler never reports a failure. Set
REM LGERP_NONINTERACTIVE=1 in the task (or call the .ps1 directly) to skip it.
if not "%LGERP_NONINTERACTIVE%"=="1" pause
REM Hand the script's own result back to whoever started us. Without this the
REM exit code is `pause`'s, which is always 0 - so every Stop-Here refusal, and
REM every `Upgrade.bat -VerifyOnly` that found a problem, would be reported to the
REM caller as success. A verification that can never report failure is not one.
exit /b %LGERP_RC%
