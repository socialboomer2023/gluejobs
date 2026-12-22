@echo off
REM Deletes all demo accounts, balances and lake data so you can start fresh.
setlocal
cd /d "%~dp0"
if not exist demo-data goto :nothing
set "SURE="
set /p SURE=This deletes ALL demo accounts and balances. Type YES to continue: 
if /i not "%SURE%"=="YES" goto :cancelled
REM The database goes first: Windows refuses while the casino is running, and then nothing at all has been deleted.
if exist demo-data\casino.db del /f /q demo-data\casino.db
if exist demo-data\casino.db goto :in_use
rmdir /s /q demo-data
if exist demo-data goto :left
echo demo-data removed.
goto :end
:in_use
echo.
echo Nothing was deleted: the casino is still running. Close its window (Ctrl+C), then run this again.
goto :end
:left
echo.
echo Some files in demo-data could not be deleted. Close programs that use that folder, then run this again.
goto :end
:nothing
echo There is no demo-data folder: nothing to delete.
goto :end
:cancelled
echo Cancelled.
:end
pause
