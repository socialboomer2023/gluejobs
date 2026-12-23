@echo off
setlocal
cd /d "%~dp0"
echo Folder: %CD%
set "PY=%CD%\.venv\Scripts\python.exe"
if exist "%PY%" goto :have_env
echo First run: creating the Python environment, this takes a few minutes...
python -m venv .venv
if errorlevel 1 goto :nopython
:have_env
REM Try the packages themselves: an interrupted first install is noticed here and finished.
"%PY%" -c "import fastapi, uvicorn, pydantic, httpx, importlib.util as u, sys; sys.exit(u.find_spec('pyspark') is None)" >nul 2>nul
if not errorlevel 1 goto :ready
echo Installing requirements...
REM The tested versions first; if one of them does not exist for this Python, the newest suitable ones.
"%PY%" -m pip install -q -r requirements.lock.txt
if errorlevel 1 "%PY%" -m pip install -q -r requirements.txt
if errorlevel 1 goto :fail
:ready
if "%CASINO_DATA_DIR%"=="" set "CASINO_DATA_DIR=%CD%\demo-data"
set "U=%~1"
set "R=%~2"
if "%U%"=="" set /p U=Username for the new staff account (3+ characters, e.g. amira): 
if "%R%"=="" set /p R=Role - viewer, support, finance or admin [admin]: 
if "%R%"=="" set "R=admin"
if "%U%"=="" goto :nouser
echo Accounts are stored in: %CASINO_DATA_DIR%
"%PY%" tools\create_staff.py --username "%U%" --role "%R%"
if errorlevel 1 goto :end
"%PY%" tools\create_staff.py --enroll-missing
goto :end
:nouser
echo No username entered.
goto :end
:nopython
echo Python was not found. Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
goto :end
:fail
echo Installing requirements failed. See the messages above.
:end
echo.
pause
