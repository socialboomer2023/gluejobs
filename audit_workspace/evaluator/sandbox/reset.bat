@echo off
REM Deletes all demo accounts, balances and lake data so you can start fresh.
cd /d "%~dp0"
if exist demo-data rmdir /s /q demo-data
echo demo-data removed.
pause
