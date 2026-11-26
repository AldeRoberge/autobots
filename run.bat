@echo off
rem autobots launcher. Double-click it, or run it from a terminal:
rem   run.bat          stop any older autobots, start fresh, open the dashboard
rem   run.bat keep     reuse a running autobots instead of restarting it
rem   run.bat check    checks and live status only; starts nothing
rem   run.bat doctor   full environment report
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" echo.& echo   Read the message above, fix it, then run run.bat again.
if "%~1"=="" (
  echo.
  echo   Press any key to close this window.
  pause >nul
)
exit /b %RC%
