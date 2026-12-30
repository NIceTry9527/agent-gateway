@echo off
rem Double-click once to put an "Agent Gateway" shortcut on the Desktop.
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcut.ps1"
if errorlevel 1 pause
endlocal
