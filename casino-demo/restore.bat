@echo off
REM Puts a backup back. Close the casino first.   restore.bat backups\casino-....db   (or drop the backup file on this file)
setlocal
cd /d "%~dp0"
set "PY=%CD%\.venv\Scripts\python.exe"
if not exist "%PY%" goto :noenv
if "%CASINO_DATA_DIR%"=="" set "CASINO_DATA_DIR=%CD%\demo-data"
set "F=%~1"
if not "%F%"=="" goto :have_file
dir /b /o-d backups\*.db
set /p F=File name of the backup (from the list above): 
if "%F%"=="" goto :end
if exist "backups\%F%" set "F=backups\%F%"
:have_file
set "SURE="
set /p SURE=Everything since this backup is replaced (the present database is kept in a folder). Type YES to continue: 
if /i not "%SURE%"=="YES" goto :end
"%PY%" tools\backup_db.py --data-dir "%CASINO_DATA_DIR%" --restore "%F%"
goto :end
:noenv
echo Start the casino once with run_trial.bat or run.bat first.
:end
pause
