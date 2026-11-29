@echo off
rem First-time setup on Windows: installs the coding-agent CLIs autobots can drive (Claude Code, Codex and others),
rem walks through the API keys in .env and signing in, then installs dependencies and runs the doctor.
rem   setup.bat            install what is missing
rem   setup.bat -Update    also upgrade what is installed
rem   setup.bat -Check     only report; installs nothing
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-harnesses.ps1" %*
set "RC=%ERRORLEVEL%"
if /i not "%~1"=="-Check" (
  call npm install --no-fund --no-audit
  call npm run doctor
)
echo.
echo   Press any key to close this window.
pause >nul
exit /b %RC%
