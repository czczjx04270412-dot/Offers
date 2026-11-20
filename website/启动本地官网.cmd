@echo off
chcp 65001 >nul
cd /d "%~dp0.."
if not exist "node_modules\vite\bin\vite.js" (
  call npm run setup
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
if not exist "ai-resume-optimization\service\node_modules\fastify\package.json" (
  call npm run resume:setup
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call npm run resume:ensure
if errorlevel 1 (
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\ai-job-application\consumer\server\start-mail.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local-features.ps1"
call npm run agent:ensure
if errorlevel 1 (
  pause
  exit /b 1
)
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:5186/' -UseBasicParsing -TimeoutSec 2; if ($r.Content.Contains('knowvia-workspace')) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 (
  start "" "http://127.0.0.1:5186/"
  exit /b 0
)
call npm run dev -- --open
pause
