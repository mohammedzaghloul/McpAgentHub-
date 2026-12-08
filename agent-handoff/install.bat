@echo off
setlocal
title Agent queue - install
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist "%~dp0setup.mjs" goto nopack

echo Setting up the agent queue for this Windows user. This runs once, no questions asked.
echo.

rem C:\agent-queue is the usual place. If this account cannot write there, fall back to the
rem per-user folder, which never needs admin rights.
set "HOME_DIR=C:\agent-queue"
mkdir "%HOME_DIR%" >nul 2>nul
mkdir "%HOME_DIR%\.write-test" >nul 2>nul
if not exist "%HOME_DIR%\.write-test" goto useappdata
rmdir "%HOME_DIR%\.write-test" >nul 2>nul
goto havehome

:useappdata
set "HOME_DIR=%LOCALAPPDATA%\agent-queue"
if "%LOCALAPPDATA%"=="" set "HOME_DIR=%USERPROFILE%\agent-queue"
mkdir "%HOME_DIR%" >nul 2>nul

:havehome
echo Installing into "%HOME_DIR%"
echo.

rem Queue folder: one dragged onto this file, else the one chosen last time, else the install folder.
set "PROJECT=%~1"
if not "%PROJECT%"=="" goto haveproject
if exist "%HOME_DIR%\project.txt" set /p PROJECT=<"%HOME_DIR%\project.txt"
if "%PROJECT%"=="" set "PROJECT=%HOME_DIR%"
:haveproject
if "%PROJECT:~-1%"=="\" set "PROJECT=%PROJECT:~0,-1%"
if "%PROJECT:~-1%"==":" set "PROJECT=%PROJECT%\"
for %%I in ("%PROJECT%") do set "PROJECT=%%~fI"
rem A remembered folder that is gone falls back to the install folder instead of stopping.
if not exist "%PROJECT%\." set "PROJECT=%HOME_DIR%"

echo Queue folder: "%PROJECT%"
echo To point it at your own code later, drag that folder onto the "Agent queue" shortcut.
echo.

rem Desktop shortcut, so every run after this one is a single double-click.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; $p=[IO.Path]::Combine([Environment]::GetFolderPath('Desktop'),'Agent queue.lnk'); $s=$w.CreateShortcut($p); $s.TargetPath='%HOME_DIR%\start.bat'; $s.WorkingDirectory='%HOME_DIR%'; $s.Description='Agent queue'; $s.Save()" >nul 2>nul
if not errorlevel 1 goto haveShortcut
rem No PowerShell here: drop a plain launcher on the Desktop instead.
(echo @echo off&echo call "%HOME_DIR%\start.bat" %%*) >"%USERPROFILE%\Desktop\Agent queue.bat" 2>nul
:haveShortcut

node "%~dp0setup.mjs" --global --start "%PROJECT%" --home "%HOME_DIR%"
echo.
echo Stopped. You can close this window. Next time use the "Agent queue" shortcut on the Desktop.
pause
exit /b 0

:noproject
echo Folder not found: "%PROJECT%"
echo.
pause
exit /b 1

:nopack
echo Keep install.bat next to the other files from the zip, then double-click it again.
echo.
pause
exit /b 1

:nonode
echo Node.js is not installed on this PC.
echo Install the LTS version from https://nodejs.org/ then double-click install.bat again.
echo.
pause
exit /b 1
