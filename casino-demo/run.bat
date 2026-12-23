@echo off
REM WINDFALL Casino demo: one-click start on Windows.
REM Needs Python 3.11+ (python.org, tick "Add python.exe to PATH").
REM Java 17+ is only needed for "Run pipeline" in the staff back office (/backoffice).
setlocal
cd /d "%~dp0"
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
set "CASINO_ENV=dev"
if "%CASINO_DATA_DIR%"=="" set "CASINO_DATA_DIR=%CD%\demo-data"
if "%CASINO_PORT%"=="" set "CASINO_PORT=8000"
REM Python tries the port itself: the words in the output of netstat depend on the language of Windows.
"%PY%" -c "import socket,sys; sys.exit(socket.socket().connect_ex(('127.0.0.1',int('%CASINO_PORT%')))==0)"
if errorlevel 1 goto :port_busy
start "" http://127.0.0.1:%CASINO_PORT%/
echo.
echo WINDFALL Casino demo is running at http://127.0.0.1:%CASINO_PORT%/   (press Ctrl+C to stop)
"%PY%" -m uvicorn casino.api:app --host 127.0.0.1 --port %CASINO_PORT% --no-proxy-headers
if errorlevel 1 pause
goto :eof
:port_busy
echo Port %CASINO_PORT% is already used by another program. Close it, or run:  set CASINO_PORT=8001 ^& run.bat
pause
goto :eof
:nopython
echo Python was not found. Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
pause
goto :eof
:fail
echo Installing requirements failed. See the messages above.
pause
