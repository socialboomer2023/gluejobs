@echo off
REM Opens a private, encrypted connection to the test casino on AWS. No keys or passwords are stored in this file.
setlocal
set "PROFILE=windfall"
if "%AWS_CASINO_REGION%"=="" set "AWS_CASINO_REGION=us-east-1"
REM Windows may not know a program that was installed a moment ago: look in the usual folders as well.
REM Version 2 of the AWS tool comes first, an old version 1 has no "login".
set "PATH=%ProgramFiles%\Amazon\AWSCLIV2;%PATH%;%ProgramFiles%\Amazon\SessionManagerPlugin\bin"
where aws >nul 2>nul
if errorlevel 1 goto :no_cli
where session-manager-plugin >nul 2>nul
if errorlevel 1 goto :no_plugin
call aws configure set region %AWS_CASINO_REGION% --profile %PROFILE%
call aws sts get-caller-identity --profile %PROFILE% >nul 2>nul
if not errorlevel 1 goto :signed_in
echo Your browser opens now. Sign in to AWS the way you always do, then come back here.
call aws login --profile %PROFILE%
if errorlevel 1 goto :no_login
:signed_in
set "ID="
for /f "usebackq tokens=1" %%i in (`aws ec2 describe-instances --profile %PROFILE% --filters "Name=tag:Name,Values=windfall-casino" "Name=instance-state-name,Values=pending,running,stopping,stopped" --query "Reservations[].Instances[].InstanceId" --output text`) do set "ID=%%i"
if "%ID%"=="" goto :no_server
if /i "%~1"=="stop" goto :stop
set "STATE="
for /f "usebackq tokens=1" %%s in (`aws ec2 describe-instances --profile %PROFILE% --instance-ids %ID% --query "Reservations[].Instances[].State.Name" --output text`) do set "STATE=%%s"
if /i "%STATE%"=="running" goto :tunnel
echo The server is switched off. Starting it, this takes a few minutes...
if /i "%STATE%"=="stopping" call aws ec2 wait instance-stopped --profile %PROFILE% --instance-ids %ID%
call aws ec2 start-instances --profile %PROFILE% --instance-ids %ID% >nul
if errorlevel 1 goto :failed
call aws ec2 wait instance-status-ok --profile %PROFILE% --instance-ids %ID%
:tunnel
echo.
echo When you see "Waiting for connections", open in your browser:
echo    Players: http://127.0.0.1:8001/
echo    Staff:   http://127.0.0.1:8001/backoffice
echo Leave this window open while you play. Ctrl+C ends the connection; the server keeps running.
echo.
call aws ssm start-session --profile %PROFILE% --target %ID% --document-name AWS-StartPortForwardingSession --parameters portNumber="8000",localPortNumber="8001"
if errorlevel 1 goto :failed
goto :end
:stop
call aws ec2 stop-instances --profile %PROFILE% --instance-ids %ID% >nul
if errorlevel 1 goto :failed
echo The server is being switched off. Accounts and balances stay. Start connect.bat to use it again.
goto :end
:no_cli
echo The AWS command line tool is missing. See step 6 of GUIDE_AWS.md, then open a new window.
goto :end
:no_plugin
echo The Session Manager plugin is missing. See step 6 of GUIDE_AWS.md, then open a new window.
goto :end
:no_login
echo The sign-in did not work. If "login" is an unknown command, install the newest AWS command line tool (step 6 of GUIDE_AWS.md).
goto :end
:no_server
echo No server named windfall-casino was found in region %AWS_CASINO_REGION%.
echo Check the region at the top right of the AWS website. For another region:  set AWS_CASINO_REGION=us-east-2
goto :end
:failed
echo That did not work. Copy the text above and send it to Claude.
:end
echo.
pause
