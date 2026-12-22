@echo off
REM Runs all unit, UI-flow and end-to-end tests. Needs Java 17+ for the Spark tests.
setlocal
cd /d "%~dp0"
set "PY=%CD%\.venv\Scripts\python.exe"
if exist "%PY%" goto :have_env
echo First run: creating the Python environment, this takes a few minutes...
python -m venv .venv
if errorlevel 1 goto :nopython
:have_env
REM Try the packages themselves: an interrupted first install is noticed here and finished.
"%PY%" -c "import fastapi, uvicorn, pydantic, httpx, pytest, importlib.util as u, sys; sys.exit(u.find_spec('pyspark') is None)" >nul 2>nul
if not errorlevel 1 goto :ready
echo Installing requirements...
"%PY%" -m pip install -q -r requirements.txt
if errorlevel 1 goto :fail
:ready
"%PY%" -m pytest -q -W ignore tests
pause
goto :eof
:nopython
echo Python was not found. Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
pause
goto :eof
:fail
echo Installing requirements failed. See the messages above.
pause
