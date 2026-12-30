@echo off
rem Agent Gateway - double-click launcher.
rem Starts the gateway if it is not running yet, then opens the panel in
rem a standalone Edge app window (default browser without Edge).
rem Closing that window does NOT stop the gateway; double-click this
rem file again any time to reopen the panel.
rem Optional argument: path to config.json (default: config.json here).
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 20+ from https://nodejs.org then retry.
  pause
  exit /b 1
)
rem Minimized console: the launcher exits by itself once the panel is
rem open, and the gateway keeps running detached and hidden.
start "Agent Gateway" /min node "%~dp0src\launch.mjs" %*
endlocal
