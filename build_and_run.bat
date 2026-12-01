@echo off
cd "C:\Users\Administrator\Desktop\Member App\backend"
call npm install --no-audit --no-fund 2>nul
call npx tsc --noEmit 2>nul
if %errorlevel% neq 0 (
  echo TypeScript compile failed
  exit /b %errorlevel%
)
echo Starting MembaPay API...
call node dist/index.js