@echo off
rem Starts the ChatPilot server automatically (minimised) whenever you log in to Windows.
schtasks /Create /TN "ChatPilot Server" /TR "cmd /c start \"ChatPilot Server\" /min \"%~dp0start-server.bat\"" /SC ONLOGON /F
if errorlevel 1 ( echo Could not create the task. & pause & exit /b 1 )
echo Done. ChatPilot Server will start every time you log in.
echo Tip: in Windows Settings, turn off Sleep for when the PC is plugged in, so the bot stays online.
pause
