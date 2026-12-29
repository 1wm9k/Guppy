@echo off
cd /d "%~dp0"
setlocal
set "PATH=%CD%\runtime;%PATH%"
if not exist node_modules\lucide (
 call npm.cmd ci
 if errorlevel 1 goto failed
)
node server.mjs --open
if not errorlevel 1 exit /b
:failed
pause
