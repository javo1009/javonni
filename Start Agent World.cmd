@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title Agent World
if not exist "scripts\local.mjs" (
  echo Extract the whole ZIP before starting Agent World.
  goto failed
)
set "AW_HOME=%LOCALAPPDATA%\AgentWorld"
set "NODE_DIR=%AW_HOME%\node-v22.24.0-win-x64"
set "PATH=%NODE_DIR%;%PATH%"
if exist "%NODE_DIR%\npm.cmd" if exist "%NODE_DIR%\node.exe" goto launch
echo Downloading Node.js for Agent World ...
if not exist "%AW_HOME%" mkdir "%AW_HOME%" || goto failed
set "NODE_ZIP=%AW_HOME%\node.zip"
curl.exe --fail --location --retry 2 --output "%NODE_ZIP%" "https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip" || goto failed
powershell.exe -NoProfile -NonInteractive -Command "if ((Get-FileHash -LiteralPath $env:NODE_ZIP -Algorithm SHA256).Hash -ne '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366') { throw 'Node.js download verification failed' }" || goto failed
tar.exe -xf "%NODE_ZIP%" -C "%AW_HOME%" || goto failed
del "%NODE_ZIP%"
:launch
"%NODE_DIR%\node.exe" scripts\local.mjs %1
if errorlevel 1 goto failed
exit /b 0
:failed
echo Could not start Agent World. Check the error above and see README.md.
if not defined CI pause
exit /b 1
