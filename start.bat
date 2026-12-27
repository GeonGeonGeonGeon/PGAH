@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 끊긴 업데이트를 되돌리면 이 파일도 바뀔 수 있어, 한 덩어리로 읽히게 묶는다
(
  if exist data\update\running.json node data\update\update.mjs data\update\running.json recover
  node scripts\start.js || pause
  exit /b
)
