@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File bootstrap.ps1
if errorlevel 1 goto failed
runtime\node.exe server.mjs --open
if not errorlevel 1 exit /b
:failed
pause
exit /b 1
