@echo off
setlocal
cd /d "%~dp0"
if exist .guppy-update\applying.json (
  if not exist runtime\node.exe goto failed
  runtime\node.exe app\update-core.mjs
  if errorlevel 1 goto failed
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File app\bootstrap.ps1
if errorlevel 1 goto failed
runtime\node.exe app\update-core.mjs
if errorlevel 1 goto failed
runtime\node.exe app\server.mjs --portable-launch --open
if not errorlevel 1 exit /b
:failed
pause
exit /b 1
