@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Deploy-LGERP.ps1" -Test -Session "nirc-app01" -Target btcadmin@95.111.217.29 %*