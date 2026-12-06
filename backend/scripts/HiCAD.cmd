@echo off
cd /d "%~dp0..\.."
if "%~1"=="" (
  node backend\dist\server\launcher.js --app-dir dist
) else (
  node backend\dist\server\launcher.js --app-dir dist --open "%~1"
)
pause
