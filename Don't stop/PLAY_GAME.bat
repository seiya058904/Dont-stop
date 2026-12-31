@echo off
setlocal EnableExtensions
for %%I in ("%~dp0.") do set "GAME_DIR=%%~fI"
set "GODOT_LOCAL=%~dp0..\archive\workspace-support\_tools\godot\4.8\Godot_v4.8-stable_win64.exe"
set "GODOT_SHARED=D:\tools\godot\4.8\Godot_v4.8-stable_win64.exe"
if defined GODOT if exist "%GODOT%" goto :godot_found
if defined GODOT_EXE if exist "%GODOT_EXE%" (
    set "GODOT=%GODOT_EXE%"
    goto :godot_found
)
if exist "%GODOT_LOCAL%" (
    set "GODOT=%GODOT_LOCAL%"
    goto :godot_found
)
set "GODOT=%GODOT_SHARED%"
:godot_found
set "SOURCE_RUNTIME_DIR=%GAME_DIR%\build\source-runtime"
set "SOURCE_RUNTIME_EXE=%SOURCE_RUNTIME_DIR%\Don't stop.exe"
if not exist "%GODOT%" (
    echo The Godot 4.8 runtime was not found.
    echo Checked %%GODOT%%, %%GODOT_EXE%%, "%GODOT_LOCAL%", and "%GODOT_SHARED%".
    echo See README-PLAY.md in this project folder.
    pause
    exit /b 1
)
if not exist "%GAME_DIR%\.godot\global_script_class_cache.cfg" (
    echo Preparing game assets for the first launch...
    "%GODOT%" --headless --path "%GAME_DIR%" --editor --import --quit --log-file "%GAME_DIR%\first-launch.log"
    if errorlevel 1 (
        echo Asset preparation failed. See first-launch.log.
        pause
        exit /b 1
    )
    findstr /C:"ERROR:" "%GAME_DIR%\first-launch.log" >nul
    if errorlevel 2 goto :import_failed
    if not errorlevel 1 (
        rem Godot can request the cursor and font before a clean import has generated them.
        findstr /C:"res://Sprites/1 cursor.png." /C:"res://fonts/fusion-pixel.otf." "%GAME_DIR%\first-launch.log" >nul
        if errorlevel 1 goto :import_failed
        "%GODOT%" --headless --path "%GAME_DIR%" --editor --import --quit --log-file "%GAME_DIR%\verify-import.log"
        if errorlevel 1 goto :import_failed
        findstr /C:"ERROR:" "%GAME_DIR%\verify-import.log" >nul
        if errorlevel 2 goto :import_failed
        if not errorlevel 1 goto :import_failed
    )
)
if not exist "%SOURCE_RUNTIME_DIR%" mkdir "%SOURCE_RUNTIME_DIR%"
echo Building the source Release runtime...
start "" /wait "%GODOT%" --headless --path "%GAME_DIR%" --export-release "Windows x64 Release" "%SOURCE_RUNTIME_EXE%" --log-file "%GAME_DIR%\source-export.log"
if errorlevel 1 (
    echo Source Release export failed. See source-export.log.
    pause
    exit /b 1
)
findstr /C:"ERROR:" "%GAME_DIR%\source-export.log" >nul
if not errorlevel 1 (
    echo Source Release export reported errors. See source-export.log.
    pause
    exit /b 1
)
if not exist "%SOURCE_RUNTIME_EXE%" (
    echo Source Release executable was not produced.
    pause
    exit /b 1
)
start "Don't Stop (source Release)" "%SOURCE_RUNTIME_EXE%"
exit /b 0

:import_failed
echo Asset preparation failed. See first-launch.log and verify-import.log if present.
pause
exit /b 1
