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
echo.
echo Checking staff accounts...
"%PY%" tools\create_staff.py --list
if errorlevel 2 goto :refused
if not errorlevel 1 goto :staff_ok
echo.
echo There is no active admin account yet. Let's create one now (you type the password; it is not shown).
set "U="
set /p U=Admin username (3+ characters, e.g. amira): 
if "%U%"=="" goto :end
"%PY%" tools\create_staff.py --username "%U%" --role admin
"%PY%" tools\create_staff.py --list
if errorlevel 1 goto :staff_fail
echo.
echo Tip: run create_staff.bat once more to add a SECOND admin (needed to approve RTP changes and large credits).
:staff_ok
"%PY%" tools\create_staff.py --enroll-missing
if errorlevel 1 goto :mfa_fail
echo.
set "CASINO_ENV=prod"
REM Staff two-factor sign-in stays on (the default in prod). Accounts without it were set up above.
set "CASINO_ALLOW_MOCK_PSP=1"
set "CASINO_ALLOW_MOCK_KYC=1"
set "CASINO_ALLOW_NO_GEO=1"
REM A closed trial may start with one admin. Real money needs two: remove this line then.
set "CASINO_ACCEPT_SINGLE_ADMIN=1"
REM set CASINO_ALERT_WEBHOOK=https://hooks.slack.com/services/XXX/YYY/ZZZ
if "%CASINO_PORT%"=="" set "CASINO_PORT=8000"
REM Python tries the port itself: the words in the output of netstat depend on the language of Windows.
"%PY%" -c "import socket,sys; sys.exit(socket.socket().connect_ex(('127.0.0.1',int('%CASINO_PORT%')))==0)"
if errorlevel 1 goto :port_busy
echo Accounts are read from: %CASINO_DATA_DIR%
echo Players: http://127.0.0.1:%CASINO_PORT%/      Staff: http://127.0.0.1:%CASINO_PORT%/backoffice      (Ctrl+C to stop)
"%PY%" -m uvicorn casino.api:app --host 127.0.0.1 --port %CASINO_PORT% --no-proxy-headers
goto :end
:port_busy
echo.
echo Port %CASINO_PORT% is already used by another program (the number in the last column below is its process id):
netstat -ano | findstr /C:":%CASINO_PORT% "
echo.
echo Close that program (or an earlier copy of this casino), or use another port: close this window, open a new
echo Command Prompt in this folder and run:   set CASINO_PORT=8001 ^& run_trial.bat
goto :end
:staff_fail
echo Still no admin account. Please send me everything shown above.
goto :end
:refused
echo.
echo The casino was not started: see the reason above. Do not delete anything; send me the message.
goto :end
:mfa_fail
echo.
echo Two-factor sign-in is not set up for every staff account (see above), so the casino was not started.
echo Have your phone with an authenticator app ready and run this file again.
goto :end
:nopython
echo Python was not found. Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
goto :end
:fail
echo Installing requirements failed. See the messages above.
:end
echo.
pause
