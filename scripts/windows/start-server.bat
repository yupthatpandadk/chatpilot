@echo off
rem ChatPilot server for Windows. Double-click to start. Keep this window open (or minimised).
title ChatPilot Server
cd /d "%~dp0..\.."

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org and run this again.
  start https://nodejs.org
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo First run: fill in your Twitch app details in the file that opens, save it, then run this again.
  notepad ".env"
  exit /b 0
)

rem Lets the Update Center install updates (the server exits with code 42 to ask for one).
set CHATPILOT_UPDATER=windows

:loop
echo [%date% %time%] Starting ChatPilot server...
node --env-file=.env server\index.js
if %errorlevel%==42 (
  echo [%date% %time%] Installing update...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"
  goto loop
)
echo [%date% %time%] Server stopped. Restarting in 5 seconds (close this window to stop)...
timeout /t 5 /nobreak >nul
goto loop
