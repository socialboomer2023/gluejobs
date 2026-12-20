@echo off
REM WINDFALL Casino demo: one-click start on Windows.
REM Needs Python 3.11+ (python.org, tick "Add python.exe to PATH").
REM Java 17+ is only needed for "Run pipeline" in the staff back office (/backoffice).
cd /d "%~dp0"
if not exist .venv (
  echo Creating virtual environment...
  python -m venv .venv || goto :nopython
)
call .venv\Scripts\activate.bat
echo Installing requirements (first run takes a few minutes)...
python -m pip install -q -r requirements.txt || goto :fail
set CASINO_DATA_DIR=demo-data
start "" http://127.0.0.1:8000/
echo.
echo WINDFALL Casino demo is running at http://127.0.0.1:8000/   (press Ctrl+C to stop)
python -m uvicorn casino.api:app --port 8000
goto :eof
:nopython
echo Python was not found. Install it from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
pause
goto :eof
:fail
echo Installing requirements failed. See the messages above.
pause
