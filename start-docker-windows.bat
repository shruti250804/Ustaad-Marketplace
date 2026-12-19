@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo     Ustaad Marketplace - Docker Startup
echo ============================================
echo.

docker info >nul 2>&1
if errorlevel 1 (
  echo ERROR: Docker Desktop is not running.
  echo Open Docker Desktop, wait until it is ready, then run this file again.
  pause
  exit /b 1
)

echo Building and starting all services...
docker compose up --build -d
if errorlevel 1 (
  echo.
  echo ERROR: Docker could not start the project.
  echo Run: docker compose logs
  pause
  exit /b 1
)

echo Waiting for the backend to become healthy...
for /L %%I in (1,1,90) do (
  powershell -NoProfile -Command "try { $r=Invoke-WebRequest -UseBasicParsing http://127.0.0.1:4000/health -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; exit 1" >nul 2>&1
  if not errorlevel 1 goto ready
  timeout /t 2 /nobreak >nul
)

echo.
echo ERROR: Backend did not become ready in time.
docker compose logs --tail=80 backend
pause
exit /b 1

:ready
echo.
echo All services are ready.
echo Customer App: http://127.0.0.1:8080
echo Provider App: http://127.0.0.1:8081
echo API Docs:     http://127.0.0.1:4000/api-docs
echo AI Docs:      http://127.0.0.1:8000/docs
echo.
docker compose ps
start "" "http://127.0.0.1:8080"
start "" "http://127.0.0.1:8081"
pause

