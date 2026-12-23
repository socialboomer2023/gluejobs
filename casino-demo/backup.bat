@echo off
REM Makes a backup of the casino database. Safe while the casino is running.
setlocal
cd /d "%~dp0"
set "PY=%CD%\.venv\Scripts\python.exe"
if not exist "%PY%" goto :noenv
if "%CASINO_DATA_DIR%"=="" set "CASINO_DATA_DIR=%CD%\demo-data"
"%PY%" tools\backup_db.py --data-dir "%CASINO_DATA_DIR%" --out backups
if errorlevel 1 goto :end
echo.
echo Copy the new file from the folder "backups" to another disk. Keep one copy of ledger.key somewhere else, too:
echo   %CASINO_DATA_DIR%\ledger.key
goto :end
:noenv
echo Start the casino once with run_trial.bat or run.bat first.
:end
pause
