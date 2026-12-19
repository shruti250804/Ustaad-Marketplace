@echo off
setlocal
cd /d "%~dp0"
docker compose down
echo Ustaad Marketplace services have been stopped.
pause

