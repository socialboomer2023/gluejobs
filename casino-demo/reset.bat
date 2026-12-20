@echo off
REM Deletes all demo accounts, balances and lake data so you can start fresh.
cd /d "%~dp0"
set /p SURE=This deletes ALL demo accounts and balances. Type YES to continue: 
if /i not "%SURE%"=="YES" (echo Cancelled. & pause & goto :eof)
if exist demo-data rmdir /s /q demo-data
echo demo-data removed.
pause
