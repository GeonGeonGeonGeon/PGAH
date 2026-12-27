@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 없습니다. 아래 명령으로 설치하고, 새 창에서 setup.bat 을 다시 실행하세요.
  echo   winget install --id OpenJS.NodeJS.LTS -e
  pause
  exit /b 1
)
node scripts\setup.js
pause
