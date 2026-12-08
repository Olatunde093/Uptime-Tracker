@echo off

cd /d "C:\Users\User\OneDrive - globaltrybe.com\Desktop\etrade-monitor-starter"

if not exist "logs" mkdir "logs"

echo ==================================================>> "logs\scheduler.log"
echo Monitor started: %date% %time%>> "logs\scheduler.log"

call npm run check >> "logs\scheduler.log" 2>&1
set EXIT_CODE=%ERRORLEVEL%

echo Monitor finished: %date% %time%>> "logs\scheduler.log"
echo Exit code: %EXIT_CODE%>> "logs\scheduler.log"
echo.>> "logs\scheduler.log"

exit /b %EXIT_CODE%