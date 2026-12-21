@echo off
REM Runs all unit, UI-flow and end-to-end tests. Needs Java 17+ for the Spark tests.
cd /d "%~dp0"
if not exist .venv python -m venv .venv
call .venv\Scripts\activate.bat
python -m pip install -q -r requirements.txt
python -m pytest -q -W ignore tests
pause
