@echo off
setlocal
title Agent queue
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "%~dp0start.mjs" goto nopack

rem Queue folder: one dragged onto this file, else the one saved last time, else this folder.
set "PROJECT=%~1"
if not "%PROJECT%"=="" goto fromdrag
if exist "%~dp0project.txt" set /p PROJECT=<"%~dp0project.txt"
if "%PROJECT%"=="" set "PROJECT=%~dp0"
goto normalize

:fromdrag
if exist "%PROJECT%\." goto normalize
rem A file was dropped instead of a folder: use the folder it lives in.
for %%I in ("%PROJECT%") do set "PROJECT=%%~dpI"

:normalize
if "%PROJECT:~-1%"=="\" set "PROJECT=%PROJECT:~0,-1%"
if "%PROJECT:~-1%"==":" set "PROJECT=%PROJECT%\"
for %%I in ("%PROJECT%") do set "PROJECT=%%~fI"
if "%~1"=="" if not exist "%PROJECT%\." set "PROJECT=%~dp0"
if "%PROJECT:~-1%"=="\" set "PROJECT=%PROJECT:~0,-1%"
if not exist "%PROJECT%\." goto noproject

echo ============================================
echo   Agent queue
echo   project: "%PROJECT%"
echo ============================================
echo.

rem Registration is idempotent: it only writes the MCP server and the instruction file
rem for the tools that are installed, and it never overwrites a working config.
echo [1/3] registering the MCP server and instructions for installed tools...
set "HOME_DIR=%~dp0"
if "%HOME_DIR:~-1%"=="\" set "HOME_DIR=%HOME_DIR:~0,-1%"
if exist "%~dp0setup.mjs" (
  node "%~dp0setup.mjs" --global --home "%HOME_DIR%" >nul 2>nul
  if errorlevel 1 echo       [!] setup reported a problem; carrying on.
) else (
  echo       setup.mjs is not here; skipping registration.
)
echo.
echo [2/3] choosing a tool that is installed on this machine...
if exist "%~dp0set-tool.mjs" node "%~dp0set-tool.mjs" --auto
if errorlevel 1 echo       [!] no background tool found. Install OpenCode, then double-click this file again.
echo.
echo [3/3] starting the dashboard and the watcher in the background...
echo       the page opens by itself. close this window to stop both.
echo.
node "%~dp0start.mjs" "%PROJECT%"
echo.
echo Stopped. You can close this window.
pause
exit /b 0

:noproject
echo Folder not found: "%PROJECT%"
echo Drag your project folder onto this file, or double-click it with nothing dragged.
echo.
pause
exit /b 1

:nopack
echo Keep start.bat next to the other agent-queue files, then try again.
echo.
pause
exit /b 1

:nonode
echo Node.js is not installed on this PC.
echo Install the LTS version from https://nodejs.org/ then try again.
echo.
pause
exit /b 1
